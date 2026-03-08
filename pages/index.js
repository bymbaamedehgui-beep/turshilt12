import { useState, useEffect, useRef, useCallback } from 'react';
import Head from 'next/head';

// ── Constants ────────────────────────────────────────────
const SEC1_CHOICES = ['A','B','C','D','E'];
const SEC2_ROWS = ['a','b','c','d','e','f','g','h'];
const SEC2_SUBS = ['2.1','2.2','2.3','2.4'];
const TOPICS = ['Алгебр','Геометр','Тригонометр','Статистик','Тооны онол','Анализ','Функц','Бусад'];
const SUBJECTS = ['Математик','Физик','Хими','Биологи','Монгол хэл','Түүх','Газарзүй','Англи хэл'];
const TOPIC_COLORS = ['#3b82f6','#8b5cf6','#f59e0b','#06b6d4','#10b981','#ef4444','#f97316','#6366f1'];
const PAGES = [
  {id:'home', label:'Нүүр'},
  {id:'create', label:'Шалгалт үүсгэх'},
  {id:'material', label:'Материал'},
  {id:'upload', label:'Зураг оруулах'},
  {id:'board', label:'Жагсаалт'},
  {id:'analytics', label:'Анализ'},
  {id:'students', label:'Сурагчид'},
];

function uid() { return Math.random().toString(36).slice(2)+Date.now().toString(36); }
function pf(v) { const n=parseFloat(v); return isNaN(n)?0:n; }
function eyeshGrade(sc) {
  if(sc>=90) return {g:'A',l:'Онц',c:'#15803d'};
  if(sc>=80) return {g:'B',l:'Сайн',c:'#1d4ed8'};
  if(sc>=70) return {g:'C',l:'Дунд сайн',c:'#0369a1'};
  if(sc>=60) return {g:'D',l:'Хангалттай',c:'#d97706'};
  if(sc>=50) return {g:'E',l:'Хангалтгүй',c:'#ea580c'};
  return {g:'F',l:'Тэнцээгүй',c:'#dc2626'};
}
function toScaled(earned,max){ return max>0?Math.round(earned/max*1000)/10:0; }

// ── API helpers ───────────────────────────────────────────
function getToken() { return typeof window!=='undefined'?localStorage.getItem('eyesh_token'):null; }

async function apiFetch(path, opts={}) {
  const token = getToken();
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type':'application/json',
      ...(token?{Authorization:`Bearer ${token}`}:{}),
      ...(opts.headers||{}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status===401) { localStorage.removeItem('eyesh_token'); window.location.reload(); }
  if (!res.ok) { const e=await res.json().catch(()=>({error:'Network error'})); throw new Error(e.error||'API error'); }
  return res.json();
}

// ── Anthropic API (direct from browser) ──────────────────
async function callAI(payload) {
  // Backend proxy ашиглана — API key сервер талд хадгалагдана
  const r = await fetch('/api/ai', {
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      ...(getToken()?{Authorization:'Bearer '+getToken()}:{}),
    },
    body: JSON.stringify(payload),
  });
  const rawBody = await r.text();
  if (!r.ok) throw new Error('AI API '+r.status+': '+rawBody.slice(0,300));
  const d = JSON.parse(rawBody);
  if (d.error) throw new Error(d.error.message+' ('+d.error.type+')');
  if (d.stop_reason==='max_tokens') throw new Error('max_tokens хэтэрлээ');
  const txt = (d.content||[]).find(b=>b.type==='text')?.text||'';
  if (!txt) throw new Error('AI хоосон хариулт');
  return txt;
}

async function analyzeSheet(b64, mime, cfg) {
  const {n, useSec2, enabledSubs=[]} = cfg;
  const sec2Part = useSec2 && enabledSubs.length > 0
    ? `- 2-Р ХЭСЭГ (right side): ${enabledSubs.length} sub-sections labeled ${enabledSubs.join(', ')}. Each sub-section has rows a,b,c,d,e,f,g,h. Each row has digit bubbles 0-9. Detect which digit is filled for each row.`
    : `- 2-Р ХЭСЭГ: NOT used in this exam, skip it.`;
  const prompt = `You are an expert OMR (Optical Mark Recognition) system for Mongolian EYESH exam answer sheets.

SHEET LAYOUT:
- Top right corner: ХУВИЛБАР (version) column — one bubble A through J is filled = exam version
- Left side — 1-Р ХЭСЭГ: questions 1 to ${n}. Each row = one question. Bubbles: A B C D E. Detect which bubble is filled (darkened).
${sec2Part}
- Far right — ХЯНАЛТЫН ХЭСЭГ: ignore completely.

IMPORTANT RULES:
- A filled bubble = darkened/shaded circle. Empty = light/unfilled.
- If no bubble filled for a question → "BLANK"
- For version: Mongolian letters А=A, Б=B, В=C, Г=D, Д=E, Е=F, Ж=G etc.
${useSec2 ? `- For section 2 digits: look carefully at each row in each sub-section. Report digit 0-9 or "BLANK".` : ''}

Return ONLY valid JSON, no extra text:
{
  "version": "A",
  "section1": [{"q":1,"selected":"A","confidence":95}, ...for all ${n} questions],
  "section2": ${useSec2 ? `{"${enabledSubs[0]||'2.1'}":{"a":{"digit":"3","confidence":90},"b":{"digit":"BLANK","confidence":85},...},...for all enabled subs}` : '{}'}
}`;
  const txt = await callAI({
    model:'claude-sonnet-4-20250514',
    max_tokens: useSec2 ? 6000 : 4000,
    messages:[{role:'user',content:[
      {type:'image',source:{type:'base64',media_type:mime,data:b64}},
      {type:'text',text:prompt}
    ]}]
  });
  try {
    const cleaned = txt.replace(/```json|```/g,'').trim();
    const fi=cleaned.indexOf('{'), li=cleaned.lastIndexOf('}');
    return JSON.parse(cleaned.slice(fi,li+1));
  } catch { throw new Error('Parse алдаа: '+txt.slice(0,300)); }
}

async function analyzeMaterial(fileData, fileType, cfg) {
  const isPdf = fileType==='application/pdf';
  const contentBlock = isPdf
    ? {type:'document',source:{type:'base64',media_type:'application/pdf',data:fileData}}
    : {type:'image',source:{type:'base64',media_type:fileType,data:fileData}};
  const {n,subject,useSec2,sec2subs,sec2rows} = cfg;
  const enabledSubs = SEC2_SUBS.filter((_,i)=>sec2subs?.[i]);
  const prompt = `You are an expert in Mongolian EYESH exam materials. Analyze the provided exam material.
Subject: ${subject}, Section 1 questions: ${n}, Section 2: ${useSec2?'enabled ('+enabledSubs.join(',')+')':'disabled'}

PART A — Extract from the document:
1. versions_found: list of exam versions (e.g. ["А","Б","В","Г"])
2. scores: per-question score AND topic: [{"q":1,"score":2,"topic":"Алгебр"},...]
   - Topics MUST be one of: ${TOPICS.join(', ')}
3. sec2_score_per_row: score per row in section 2 (usually 5)

PART B — Solve ALL questions for ALL versions:
- section1: {"А":[{"q":1,"answer":"B","confidence":90,"reasoning":"brief"},...],...}
- section2: {"А":{"2.1":{"a":{"digit":"3","confidence":90},...},...},...}

Return ONLY valid JSON:
{"versions_found":["А","Б"],"subject":"${subject}","scores":[{"q":1,"score":2,"topic":"Алгебр"}],"sec2_score_per_row":5,"section1":{"А":[{"q":1,"answer":"B","confidence":90,"reasoning":""}]},"section2":{},"notes":""}`;
  const rawTxt = await callAI({model:'claude-sonnet-4-20250514',max_tokens:16000,messages:[{role:'user',content:[contentBlock,{type:'text',text:prompt}]}]});
  const cleaned = rawTxt.replace(/```json/g,'').replace(/```/g,'').trim();
  const fb=cleaned.indexOf('{'), lb=cleaned.lastIndexOf('}');
  if(fb===-1||lb===-1) throw new Error('JSON олдсонгүй: '+rawTxt.slice(0,200));
  try { return JSON.parse(cleaned.slice(fb,lb+1)); }
  catch(e) { throw new Error('JSON parse: '+e.message+' | '+rawTxt.slice(0,200)); }
}

// ── Scoring ───────────────────────────────────────────────
function calcScore(det, exam) {
  const {sec1Key,sec1Scores,sec2Config,sec2Enabled,sec2Score,useSec2} = exam;
  let correct=0,wrong=0,blank=0,rawEarned=0,rawMax=0;
  const sec1Results=[];
  sec1Key.forEach((key,i)=>{
    const a=det.section1?.[i];
    const sel=a?.selected||'BLANK';
    const pts=sec1Scores?.[i]||1;
    rawMax+=pts;
    if(sel==='BLANK'){blank++;sec1Results.push({q:i+1,sel,key,st:'blank',pts:0,max:pts,conf:a?.confidence||0});}
    else if(sel===key){correct++;rawEarned+=pts;sec1Results.push({q:i+1,sel,key,st:'ok',pts,max:pts,conf:a?.confidence||0});}
    else{wrong++;sec1Results.push({q:i+1,sel,key,st:'ng',pts:0,max:pts,conf:a?.confidence||0});}
  });
  const sec2Results={};
  if(useSec2&&sec2Config){
    SEC2_SUBS.forEach(sub=>{
      const isEnabled = sec2Enabled?.[sub] ?? sec2Config?.[sub]?._enabled;
      if(!isEnabled) return;
      sec2Results[sub]={};
      SEC2_ROWS.forEach(row=>{
        const kv=sec2Config?.[sub]?.[row];
        if(kv===undefined||kv===null||kv==='') return;
        const pts=sec2Score||5;
        rawMax+=pts;
        const dv=det.section2?.[sub]?.[row]?.digit||'BLANK';
        const conf=det.section2?.[sub]?.[row]?.confidence||0;
        if(dv==='BLANK'){blank++;sec2Results[sub][row]={sel:dv,key:kv,st:'blank',pts:0,max:pts,conf};}
        else if(String(dv)===String(kv)){correct++;rawEarned+=pts;sec2Results[sub][row]={sel:dv,key:kv,st:'ok',pts,max:pts,conf};}
        else{wrong++;sec2Results[sub][row]={sel:dv,key:kv,st:'ng',pts:0,max:pts,conf};}
      });
    });
  }
  const scaled=toScaled(rawEarned,rawMax);
  const grade=eyeshGrade(scaled);
  const needsReview=(det.section1||[]).some(a=>(a.confidence??100)<70);
  return{correct,wrong,blank,rawEarned,rawMax,scaled,grade,sec1Results,sec2Results,needsReview};
}

// ── Excel Export ──────────────────────────────────────────
function exportExcel(exam, students) {
  import('xlsx').then(XLSX => {
    const wb = XLSX.utils.book_new();
    const n = students.length;
    const ss = students.map(s=>s.scaled);
    const avg = n?(ss.reduce((a,b)=>a+b,0)/n).toFixed(1):0;
    const pass = students.filter(s=>s.scaled>=60).length;
    const rm = exam.sec1Scores?.reduce((a,b)=>a+b,0)||0;
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['EYESH Шалгалтын Тайлан'],[],
      ['Шалгалтын нэр:',exam.title],['Хичээл:',exam.subject],
      ['1-р хэсэг дасгал:',exam.sec1Count],['Raw дээд оноо:',rm],
      ['Оролцогч:',n],['Дундаж ЭЕШ:',avg],
      ['Тэнцсэн >=60:',(pass+'/'+n+' ('+n?(Math.round(pass/n*100))+'%':'0%')+')'],
      ['Хамгийн өндөр:',n?Math.max(...ss):'—'],['Хамгийн бага:',n?Math.min(...ss):'—'],
      [],[' Огноо:',new Date().toLocaleString('mn-MN')]
    ]),'Тойм');
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['#','Нэр','Код','Хув.','Зөв','Буруу','Хоосон','Raw','ЭЕШ','Зэрэглэл'],
      ...[...students].sort((a,b)=>b.scaled-a.scaled).map((s,i)=>[
        i+1,s.name,s.code,s.version||'—',s.correct,s.wrong,s.blank,
        s.rawEarned+'/'+s.rawMax,s.scaled,(s.grade?.g+' '+s.grade?.l)
      ])
    ]),'Жагсаалт');
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['Нэр','Код',...Array.from({length:exam.sec1Count},(_,i)=>'D'+(i+1)),'Raw','ЭЕШ','Зэрэглэл'],
      ...students.map(s=>[s.name,s.code,
        ...s.sec1Results.map(r=>r.st==='ok'?r.sel:r.st==='blank'?'○':r.sel+'('+r.key+')'),
        s.rawEarned+'/'+s.rawMax,s.scaled,s.grade?.l
      ])
    ]),'Хариулт 1-р хэсэг');
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['Дасгал','Зөв хариулт','Оноо','Сэдэв','Зөв','Буруу','Хоосон','Амжилт %'],
      ...exam.sec1Key.map((key,i)=>{
        const c=students.filter(s=>s.sec1Results[i]?.st==='ok').length;
        const bl=students.filter(s=>s.sec1Results[i]?.st==='blank').length;
        return['D'+(i+1),key,exam.sec1Scores?.[i]||1,exam.topics?.[i]||'—',c,n-c-bl,bl,n?(c/n*100).toFixed(1)+'%':'0%'];
      })
    ]),'Дасгал шинжилгээ');
    XLSX.writeFile(wb, exam.title+'_тайлан.xlsx');
  });
}

function exportAnalytics(exam, students) {
  import('xlsx').then(XLSX => {
    const wb = XLSX.utils.book_new();
    const n = students.length;
    const ss = students.map(s=>s.scaled);
    const avg = n?(ss.reduce((a,b)=>a+b,0)/n).toFixed(1):0;
    const pass = students.filter(s=>s.scaled>=60).length;
    const grades=['A','B','C','D','E','F'];
    const gradeCounts=grades.map(g=>students.filter(s=>s.grade?.g===g).length);
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['EYESH Дүн Шинжилгээ — '+exam.title],[],
      ['Шалгалт:',exam.title],['Хичээл:',exam.subject],['Огноо:',new Date().toLocaleString('mn-MN')],[],
      ['--- Ерөнхий ---'],
      ['Нийт сурагч:',n],['Дундаж ЭЕШ:',+avg],
      ['Хамгийн өндөр:',n?Math.max(...ss):'—'],['Хамгийн бага:',n?Math.min(...ss):'—'],
      ['Медиан:',[...ss].sort((a,b)=>a-b)[Math.floor(n/2)]||'—'],
      ['Тэнцсэн (>=60):',pass],['Тэнцэх хувь:',n?+(pass/n*100).toFixed(1):0],[],
      ['--- Зэрэглэл ---'],['Зэрэглэл','Тоо','Хувь %'],
      ...grades.map((g,i)=>[g+' ('+['Онц','Сайн','Дунд сайн','Хангалттай','Хангалтгүй','Тэнцээгүй'][i]+')',gradeCounts[i],n?+(gradeCounts[i]/n*100).toFixed(1):0])
    ]),'Ерөнхий статистик');
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['#','Нэр','Код','Хувилбар','Зөв','Буруу','Хоосон','Raw','ЭЕШ оноо','Зэрэглэл'],
      ...[...students].sort((a,b)=>b.scaled-a.scaled).map((s,i)=>[
        i+1,s.name,s.code,s.version||'—',s.correct,s.wrong,s.blank,
        s.rawEarned+'/'+s.rawMax,s.scaled,s.grade?.g+' — '+s.grade?.l
      ])
    ]),'Сурагчдын жагсаалт');
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['Дасгал','Зөв хариулт','Оноо','Сэдэв','Зөв тоо','Буруу','Хоосон','Амжилт %','Хүнд байдал'],
      ...exam.sec1Key.map((key,i)=>{
        const c=students.filter(s=>s.sec1Results[i]?.st==='ok').length;
        const bl=students.filter(s=>s.sec1Results[i]?.st==='blank').length;
        const pct=n?+(c/n*100).toFixed(1):0;
        return['D'+(i+1),key,exam.sec1Scores?.[i]||1,exam.topics?.[i]||'—',c,n-c-bl,bl,pct,pct>=80?'Хялбар':pct>=50?'Дунд':'Хэцүү'];
      })
    ]),'Дасгал шинжилгээ');
    const topicMap={};
    exam.sec1Key.forEach((_,i)=>{
      const t=exam.topics?.[i]||'Бусад';
      if(!topicMap[t]) topicMap[t]={total:0,correct:0,score:0,maxScore:0};
      topicMap[t].total+=n;topicMap[t].maxScore+=(exam.sec1Scores?.[i]||1)*n;
      students.forEach(s=>{if(s.sec1Results[i]?.st==='ok'){topicMap[t].correct++;topicMap[t].score+=(exam.sec1Scores?.[i]||1);}});
    });
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['Сэдэв','Нийт асуулт','Зөв хариулт','Амжилт %'],
      ...Object.entries(topicMap).map(([t,d])=>[t,d.total/n,d.correct/n,n?+(d.correct/d.total*100).toFixed(1):0])
    ]),'Сэдвийн шинжилгээ');
    const ranges=[[0,10],[10,20],[20,30],[30,40],[40,50],[50,60],[60,70],[70,80],[80,90],[90,100]];
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
      ['Онооны интервал','Сурагч тоо','Хувь %'],
      ...ranges.map(([lo,hi])=>{const cnt=students.filter(s=>s.scaled>=lo&&s.scaled<(hi===100?101:hi)).length;return[lo+'-'+hi,cnt,n?+(cnt/n*100).toFixed(1):0];})
    ]),'Оноо тархалт');
    XLSX.writeFile(wb, exam.title+'_анализ.xlsx');
  });
}

// ─────────────────────────────────────────────────────────
// COMPONENTS
// ─────────────────────────────────────────────────────────

function Spinner() {
  return <div style={{width:20,height:20,border:'3px solid #e2e8f0',borderTopColor:'#dc2626',borderRadius:'50%',animation:'spin 0.8s linear infinite',display:'inline-block'}} />;
}

function Badge({children, color='#dc2626'}) {
  return <span style={{fontSize:11,fontWeight:700,color:'white',background:color,padding:'2px 8px',borderRadius:20}}>{children}</span>;
}



// ── Scored Panel (editable results) ──────────────────────
function ScoredPanel({scored, exam, onSave, onUpdateScored, onReset}) {
  const [editIdx, setEditIdx] = useState(null); // which sec1 question editing
  const [editSec2, setEditSec2] = useState(null); // {sub, row}

  function pct() {
    if (!scored.rawMax) return 0;
    return Math.round(scored.rawEarned / scored.rawMax * 1000) / 10;
  }

  function updateSel(qIdx, newSel) {
    const results = [...(scored.sec1Results||[])];
    const r = {...results[qIdx]};
    const key = exam?.sec1Key?.[qIdx]||'';
    const pts = exam?.sec1Scores?.[qIdx]||1;
    const oldPts = r.st==='ok'?pts:0;
    r.sel = newSel;
    if (newSel==='BLANK') r.st='blank';
    else if (newSel===key) r.st='ok';
    else r.st='ng';
    const newPts = r.st==='ok'?pts:0;
    results[qIdx] = r;
    // recalc totals
    let correct=0,wrong=0,blank=0,rawEarned=scored.rawEarned - oldPts + newPts;
    results.forEach(x=>{ if(x.st==='ok')correct++; else if(x.st==='blank')blank++; else wrong++; });
    const sec2earned = Object.values(scored.sec2Results||{}).flatMap(rows=>Object.values(rows)).reduce((s,x)=>s+(x.pts||0),0);
    const totalEarned = results.reduce((s,x)=>s+(x.pts||0),0) + sec2earned;
    const scaled = scored.rawMax>0?Math.round(totalEarned/scored.rawMax*1000)/10:0;
    onUpdateScored({...scored, sec1Results:results, correct, wrong, blank, rawEarned:totalEarned, scaled, grade:eyeshGrade(scaled)});
    setEditIdx(null);
  }

  function updateSec2(sub, row, newDigit) {
    const sec2Results = JSON.parse(JSON.stringify(scored.sec2Results||{}));
    const r = sec2Results[sub]?.[row];
    if (!r) return;
    const key = r.key;
    const pts = r.max;
    const oldPts = r.pts||0;
    r.sel = newDigit;
    if (newDigit==='BLANK') { r.st='blank'; r.pts=0; }
    else if (String(newDigit)===String(key)) { r.st='ok'; r.pts=pts; }
    else { r.st='ng'; r.pts=0; }
    const newPts = r.pts;
    const sec1earned = (scored.sec1Results||[]).reduce((s,x)=>s+(x.pts||0),0);
    const sec2earned = Object.values(sec2Results).flatMap(rows=>Object.values(rows)).reduce((s,x)=>s+(x.pts||0),0);
    const totalEarned = sec1earned + sec2earned;
    const scaled = scored.rawMax>0?Math.round(totalEarned/scored.rawMax*1000)/10:0;
    let correct=0,wrong=0,blank=0;
    [...(scored.sec1Results||[]),...Object.values(sec2Results).flatMap(rows=>Object.values(rows))].forEach(x=>{ if(x.st==='ok')correct++; else if(x.st==='blank')blank++; else wrong++; });
    onUpdateScored({...scored, sec2Results, correct, wrong, blank, rawEarned:totalEarned, scaled, grade:eyeshGrade(scaled)});
    setEditSec2(null);
  }

  const p = pct();
  const grade = eyeshGrade(p);

  return (
    <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
      <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>Дүн</div>

      {/* Summary stats */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(130px,1fr))',gap:10,marginBottom:20}}>
        {[
          ['Гүйцэтгэл',p+'%',grade.c],
          ['Зэрэглэл',grade.g+' — '+grade.l,grade.c],
          ['Зөв',scored.correct,'#16a34a'],
          ['Буруу',scored.wrong,'#dc2626'],
          ['Хоосон',scored.blank,'#94a3b8'],
          ['Raw',scored.rawEarned+'/'+scored.rawMax,'#7c3aed'],
        ].map(([l,v,c])=>(
          <div key={l} style={{background:'#f8fafc',borderRadius:10,padding:'12px 16px'}}>
            <div style={{fontSize:20,fontWeight:800,color:c}}>{v}</div>
            <div style={{fontSize:11,color:'#94a3b8'}}>{l}</div>
          </div>
        ))}
      </div>

      {/* Section 1 — editable */}
      <div style={{marginBottom:20}}>
        <div style={{fontWeight:700,fontSize:14,color:'#374151',marginBottom:6}}>1-р хэсэг — дасгал бүрийн хариулт <span style={{fontSize:11,color:'#94a3b8',fontWeight:400}}>(дарж засварлах)</span></div>
        <div style={{display:'flex',flexWrap:'wrap',gap:4}}>
          {(scored.sec1Results||[]).map((r,i)=>{
            const bg = r.st==='ok'?'#16a34a':r.st==='blank'?'#94a3b8':'#dc2626';
            const key = exam?.sec1Key?.[i]||'?';
            const isEditing = editIdx===i;
            return (
              <div key={i} style={{position:'relative'}}>
                <div onClick={()=>setEditIdx(isEditing?null:i)}
                  style={{width:38,height:46,borderRadius:6,background:bg,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',cursor:'pointer',boxShadow:isEditing?'0 0 0 2px #f59e0b':'0 1px 3px rgba(0,0,0,.15)',transition:'box-shadow .15s'}}>
                  <div style={{fontSize:8,color:'rgba(255,255,255,.7)',lineHeight:1}}>D{i+1}</div>
                  <div style={{fontSize:14,fontWeight:900,color:'white',lineHeight:1.2}}>{r.sel==='BLANK'?'—':r.sel}</div>
                  {r.st==='ng'&&<div style={{fontSize:8,color:'rgba(255,255,255,.85)',lineHeight:1}}>{key}</div>}
                </div>
                {isEditing&&(
                  <div style={{position:'absolute',top:50,left:0,zIndex:50,background:'white',borderRadius:8,boxShadow:'0 4px 20px rgba(0,0,0,.2)',padding:6,display:'flex',gap:4,flexWrap:'nowrap'}}>
                    {['A','B','C','D','E','BLANK'].map(ch=>(
                      <button key={ch} onClick={()=>updateSel(i,ch)}
                        style={{padding:'4px 7px',border:'none',borderRadius:5,fontWeight:700,fontSize:12,cursor:'pointer',
                          background:ch===r.sel?'#1e293b':ch===key?'#dcfce7':'#f1f5f9',
                          color:ch===r.sel?'white':ch===key?'#16a34a':'#374151'}}>
                        {ch==='BLANK'?'—':ch}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div style={{display:'flex',gap:16,marginTop:8,fontSize:11,color:'#64748b',flexWrap:'wrap'}}>
          <span style={{display:'flex',alignItems:'center',gap:4}}><span style={{width:10,height:10,borderRadius:2,background:'#16a34a',display:'inline-block'}}></span>Зөв</span>
          <span style={{display:'flex',alignItems:'center',gap:4}}><span style={{width:10,height:10,borderRadius:2,background:'#dc2626',display:'inline-block'}}></span>Буруу (жижигээр=зөв)</span>
          <span style={{display:'flex',alignItems:'center',gap:4}}><span style={{width:10,height:10,borderRadius:2,background:'#94a3b8',display:'inline-block'}}></span>Хоосон</span>
        </div>
      </div>

      {/* Section 2 — editable */}
      {exam?.useSec2&&scored.sec2Results&&Object.keys(scored.sec2Results).length>0&&(
        <div style={{marginBottom:20}}>
          <div style={{fontWeight:700,fontSize:14,color:'#374151',marginBottom:8}}>2-р хэсэг <span style={{fontSize:11,color:'#94a3b8',fontWeight:400}}>(дарж засварлах)</span></div>
          <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
            {Object.entries(scored.sec2Results).map(([sub,rows])=>(
              <div key={sub} style={{background:'#f8fafc',borderRadius:10,padding:'10px 14px'}}>
                <div style={{fontWeight:700,fontSize:12,color:'#7c3aed',marginBottom:6}}>{sub}</div>
                <div style={{display:'flex',flexDirection:'column',gap:4}}>
                  {Object.entries(rows).map(([row,r])=>{
                    const isEd = editSec2?.sub===sub&&editSec2?.row===row;
                    return (
                      <div key={row} style={{position:'relative',display:'flex',alignItems:'center',gap:6}}>
                        <span style={{fontSize:11,color:'#94a3b8',minWidth:12}}>{row}</span>
                        <div onClick={()=>setEditSec2(isEd?null:{sub,row})}
                          style={{padding:'3px 10px',borderRadius:5,fontSize:13,fontWeight:700,cursor:'pointer',
                            background:r.st==='ok'?'#16a34a':r.st==='blank'?'#94a3b8':'#dc2626',
                            color:'white',minWidth:30,textAlign:'center',
                            boxShadow:isEd?'0 0 0 2px #f59e0b':'none'}}>
                          {r.sel==='BLANK'?'—':r.sel}
                        </div>
                        {r.st==='ng'&&<span style={{fontSize:10,color:'#dc2626'}}>→{r.key}</span>}
                        {isEd&&(
                          <div style={{position:'absolute',left:60,top:0,zIndex:50,background:'white',borderRadius:8,boxShadow:'0 4px 20px rgba(0,0,0,.2)',padding:6,display:'flex',gap:3,flexWrap:'nowrap'}}>
                            {['0','1','2','3','4','5','6','7','8','9','BLANK'].map(d=>(
                              <button key={d} onClick={()=>updateSec2(sub,row,d==='BLANK'?'BLANK':d)}
                                style={{padding:'4px 7px',border:'none',borderRadius:5,fontWeight:700,fontSize:12,cursor:'pointer',
                                  background:d===String(r.sel)?'#1e293b':d===String(r.key)?'#dcfce7':'#f1f5f9',
                                  color:d===String(r.sel)?'white':d===String(r.key)?'#16a34a':'#374151'}}>
                                {d==='BLANK'?'—':d}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{display:'flex',gap:8}}>
        {onReset&&<button onClick={onReset}
          style={{padding:'14px 20px',background:'#f1f5f9',color:'#64748b',border:'none',borderRadius:12,fontSize:14,fontWeight:700,cursor:'pointer'}}>
          ← Дахин
        </button>}
        <button onClick={onSave} style={{flex:1,padding:14,background:'linear-gradient(135deg,#16a34a,#22c55e)',color:'white',border:'none',borderRadius:12,fontSize:15,fontWeight:800,cursor:'pointer'}}>
          Хадгалах
        </button>
      </div>
    </div>
  );
}

// ── Camera Component ──────────────────────────────────────
function CameraCapture({onCapture, onClose}) {
  const videoRef = useRef();
  const [camStream, setCamStream] = useState(null);
  const [camErr, setCamErr] = useState('');

  useEffect(() => {
    navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})
      .then(s=>{setCamStream(s);if(videoRef.current)videoRef.current.srcObject=s;})
      .catch(()=>setCamErr('Camera нэвтрэх боломжгүй'));
    return ()=>{ };
  }, []);

  function capture() {
    const canvas=document.createElement('canvas');
    canvas.width=videoRef.current.videoWidth;
    canvas.height=videoRef.current.videoHeight;
    canvas.getContext('2d').drawImage(videoRef.current,0,0);
    canvas.toBlob(blob=>{
      const reader=new FileReader();
      reader.onload=e=>onCapture(e.target.result.split(',')[1],'image/jpeg');
      reader.readAsDataURL(blob);
      camStream?.getTracks().forEach(t=>t.stop());
    },'image/jpeg',0.95);
  }

  function close() { camStream?.getTracks().forEach(t=>t.stop()); onClose(); }

  return (
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.95)',zIndex:1000,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:16}}>
      {camErr ? (
        <div style={{color:'white',textAlign:'center'}}>
          <div style={{fontSize:16,marginBottom:12}}>{camErr}</div>
          <button onClick={close} style={{padding:'10px 24px',background:'#dc2626',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>Буцах</button>
        </div>
      ) : (
        <>
          <video ref={videoRef} autoPlay playsInline style={{width:'100%',maxWidth:500,borderRadius:12,marginBottom:16}} />
          <div style={{display:'flex',gap:12}}>
            <button onClick={capture} style={{padding:'14px 32px',background:'#dc2626',color:'white',border:'none',borderRadius:12,fontWeight:800,fontSize:16,cursor:'pointer'}}>Зураг авах</button>
            <button onClick={close} style={{padding:'14px 24px',background:'#374151',color:'white',border:'none',borderRadius:12,fontWeight:700,cursor:'pointer'}}>Болих</button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Login Page ────────────────────────────────────────────
function LoginPage({onLogin}) {
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleLogin() {
    if (!user||!pass) return;
    setLoading(true); setErr('');
    try {
      const {token} = await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:user,password:pass})}).then(async r=>{
        const d=await r.json();
        if(!r.ok) throw new Error(d.error||'Алдаа');
        return d;
      });
      localStorage.setItem('eyesh_token', token);
      onLogin();
    } catch(e) { setErr(e.message); }
    setLoading(false);
  }

  return (
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'linear-gradient(135deg,#7f1d1d,#dc2626)',padding:20}}>
      <div style={{background:'white',borderRadius:20,padding:'36px 32px',width:'100%',maxWidth:360,boxShadow:'0 20px 60px rgba(0,0,0,.3)'}}>
        <div style={{textAlign:'center',marginBottom:28}}>
          <div style={{fontSize:48,marginBottom:10}}>🎯</div>
          <div style={{fontSize:22,fontWeight:900,color:'#1e293b'}}>EYESH Checker</div>
          <div style={{fontSize:13,color:'#94a3b8',marginTop:4}}>Нэвтрэх</div>
        </div>
        {err && <div style={{color:'#dc2626',fontSize:13,background:'#fef2f2',padding:'8px 12px',borderRadius:8,border:'1px solid #fecaca',marginBottom:14,textAlign:'center'}}>{err}</div>}
        <input value={user} onChange={e=>setUser(e.target.value)} placeholder="Нэвтрэх нэр" onKeyDown={e=>e.key==='Enter'&&document.querySelector('#passInp').focus()}
          style={{width:'100%',padding:'12px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:15,outline:'none',marginBottom:10,boxSizing:'border-box'}} />
        <input id="passInp" type="password" value={pass} onChange={e=>setPass(e.target.value)} placeholder="Нууц үг" onKeyDown={e=>e.key==='Enter'&&handleLogin()}
          style={{width:'100%',padding:'12px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:15,outline:'none',marginBottom:16,boxSizing:'border-box'}} />
        <button onClick={handleLogin} disabled={loading}
          style={{width:'100%',padding:13,background:'linear-gradient(135deg,#dc2626,#ef4444)',color:'white',border:'none',borderRadius:10,fontSize:15,fontWeight:700,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
          {loading&&<Spinner/>} Нэвтрэх
        </button>
      </div>
    </div>
  );
}

// ── Home Page ─────────────────────────────────────────────
function HomePage({exams, students, onSelectExam, currentExam, onDeleteExam, onNavigate}) {
  const avgScaled = students.length?(students.reduce((a,b)=>a+b.scaled,0)/students.length).toFixed(1):'—';

  return (
    <div style={{maxWidth:1200,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{background:'linear-gradient(135deg,#7f1d1d,#dc2626)',borderRadius:20,padding:'36px 32px',color:'white',marginBottom:24}}>
        <div style={{fontSize:11,letterSpacing:3,opacity:.7,marginBottom:8}}>MONGOLIAN EYESH SYSTEM</div>
        <div style={{fontSize:32,fontWeight:900,lineHeight:1.1,marginBottom:12}}>ХАРИУЛТ ХУУДАС ШАЛГАГЧ</div>
        <div style={{opacity:.8,marginBottom:20}}>Дасгал тус бурийн оноо тохируулах + ЭЕШ хэмжээст оноо тооцоолол + AI bubble detection.</div>
        <button onClick={()=>onNavigate('create')} style={{background:'white',color:'#dc2626',border:'none',borderRadius:12,padding:'12px 28px',fontWeight:800,fontSize:14,cursor:'pointer'}}>+ Шалгалт Үүсгэх</button>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(180px,1fr))',gap:12,marginBottom:24}}>
        {[['Нийт шалгалт',exams.length,'#dc2626'],['Нийт сурагч',students.length,'#8b5cf6'],['Дундаж ЭЕШ',avgScaled,'#22c55e'],['Шалгагдсан',students.length,'#f97316']].map(([label,val,c])=>(
          <div key={label} style={{background:'white',borderRadius:12,padding:'16px 20px',boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
            <div style={{fontSize:28,fontWeight:900,color:c}}>{val}</div>
            <div style={{fontSize:12,color:'#64748b',marginTop:4}}>{label}</div>
          </div>
        ))}
      </div>
      {exams.length===0?(
        <div style={{background:'white',borderRadius:12,padding:'44px',textAlign:'center',color:'#94a3b8'}}>
          <div style={{fontSize:16,fontWeight:600,marginBottom:6}}>Шалгалт байхгүй байна</div>
          <button onClick={()=>onNavigate('create')} style={{marginTop:12,padding:'10px 22px',background:'#dc2626',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>+ Шалгалт Үүсгэх</button>
        </div>
      ):(
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(270px,1fr))',gap:12}}>
          {exams.map(exam=>{
            const es=students.filter(s=>s.examId===exam.id);
            const avgS=es.length?(es.reduce((a,b)=>a+b.scaled,0)/es.length).toFixed(1):null;
            const act=currentExam?.id===exam.id;
            const rm=exam.sec1Scores?.reduce((a,b)=>a+b,0)||0;
            return (
              <div key={exam.id} onClick={()=>onSelectExam(exam)}
                style={{background:'white',borderRadius:12,padding:18,cursor:'pointer',border:`2px solid ${act?'#dc2626':'#e2e8f0'}`,boxShadow:act?'0 0 0 4px #fecaca':'0 1px 4px rgba(0,0,0,.08)',transition:'all .2s'}}>
                <div style={{display:'flex',justifyContent:'space-between',marginBottom:10}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:15,fontWeight:800,color:'#1e293b',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{exam.title}</div>
                    <div style={{fontSize:12,color:'#64748b',marginTop:2}}>{exam.subject} · {exam.sec1Count} дасгал · Raw max: {rm}</div>
                    {exam.useSec2&&<div style={{fontSize:11,color:'#059669',marginTop:1}}>2-р хэсэг</div>}
                  </div>
                  <div style={{display:'flex',gap:6,alignItems:'center'}}>
                    {act&&<Badge>Идэвхтэй</Badge>}
                    <button onClick={e=>{e.stopPropagation();if(confirm('"'+exam.title+'" устгах уу? ('+es.length+' сурагч)')){ onDeleteExam(exam.id);}}}
                      style={{padding:'4px 8px',background:'#fee2e2',border:'none',borderRadius:6,fontSize:11,color:'#dc2626',cursor:'pointer'}}>Устгах</button>
                  </div>
                </div>
                <div style={{display:'flex',gap:14,alignItems:'flex-end'}}>
                  <div><div style={{fontSize:20,fontWeight:800,color:'#dc2626'}}>{es.length}</div><div style={{fontSize:11,color:'#94a3b8'}}>Сурагч</div></div>
                  {avgS&&<div><div style={{fontSize:20,fontWeight:800,color:eyeshGrade(pf(avgS)).c}}>{avgS}</div><div style={{fontSize:11,color:'#94a3b8'}}>Дундаж ЭЕШ</div></div>}
                  <div style={{flex:1,textAlign:'right',fontSize:11,color:'#94a3b8'}}>{new Date(exam.createdAt).toLocaleDateString('mn-MN')}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Create Page ───────────────────────────────────────────
function CreatePage({onCreated, prefill}) {
  const cnt0 = prefill?.sec1Count||36;
  const [title,setTitle]=useState(prefill?.title||'');
  const [subject,setSubject]=useState(prefill?.subject||SUBJECTS[0]);
  const [cnt,setCnt]=useState(cnt0);
  const [useSec2,setUseSec2]=useState(prefill?.useSec2||false);
  const [keys,setKeys]=useState(()=>Array.from({length:cnt0},(_,i)=>prefill?.sec1Key?.[i]||'A'));
  const [scores,setScores]=useState(()=>Array.from({length:cnt0},(_,i)=>prefill?.sec1Scores?.[i]||2));
  const [topics,setTopics]=useState(()=>Array.from({length:cnt0},(_,i)=>prefill?.topics?.[i]||TOPICS[0]));
  const [sec2Score,setSec2Score]=useState(prefill?.sec2Score||5);
  const [sec2EnabledSubs,setSec2EnabledSubs]=useState([true,true,true,true]);
  const [sec2Keys,setSec2Keys]=useState(()=>{const o={};SEC2_SUBS.forEach(s=>{o[s]={};SEC2_ROWS.forEach(r=>{o[s][r]='';});});return o;});
  const [bulkScore,setBulkScore]=useState(2);
  const [bulkTopic,setBulkTopic]=useState(TOPICS[0]);

  function handleCntChange(v) {
    const n=Math.min(36,Math.max(1,parseInt(v)||1));
    setCnt(n);
    setKeys(k=>Array.from({length:n},(_,i)=>k[i]||'A'));
    setScores(s=>Array.from({length:n},(_,i)=>s[i]||2));
    setTopics(t=>Array.from({length:n},(_,i)=>t[i]||TOPICS[0]));
  }

  function handleSave() {
    if(!title.trim()) return alert('Шалгалтын нэр оруулна уу');
    const sec2Config={};
    SEC2_SUBS.forEach((sub,si)=>{
      sec2Config[sub]={_enabled:sec2EnabledSubs[si]};
      SEC2_ROWS.forEach(row=>{ sec2Config[sub][row]=sec2Keys[sub]?.[row]||''; });
    });
    const exam = {
      id:uid(), title:title.trim(), subject, sec1Count:cnt,
      sec1Key:keys, sec1Scores:scores, topics, useSec2,
      sec2Score, sec2Config, createdAt:new Date().toISOString()
    };
    onCreated(exam);
  }

  return (
    <div style={{maxWidth:900,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
        <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>1. Шалгалтын тохиргоо</div>
        <div style={{marginBottom:12}}>
          <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>Шалгалтын нэр</label>
          <input value={title} onChange={e=>setTitle(e.target.value)} placeholder="Жишээ: Математик 2024 Дадлага 1"
            style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none',boxSizing:'border-box'}} />
        </div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:12,marginBottom:12}}>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>Хичээл</label>
            <select value={subject} onChange={e=>setSubject(e.target.value)}
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none'}}>
              {SUBJECTS.map(s=><option key={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>1-р хэсэг дасгал (1-36)</label>
            <input type="number" min={1} max={36} value={cnt} onChange={e=>handleCntChange(e.target.value)}
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none',boxSizing:'border-box'}} />
          </div>
          <div style={{display:'flex',alignItems:'center',gap:10,paddingTop:24}}>
            <input type="checkbox" checked={useSec2} onChange={e=>setUseSec2(e.target.checked)} id="us2" style={{width:18,height:18}} />
            <label htmlFor="us2" style={{fontSize:14,fontWeight:600,color:'#374151',cursor:'pointer'}}>2-р хэсэг оролцуулах</label>
          </div>
        </div>
        {useSec2&&(
          <div style={{marginBottom:8,display:'flex',gap:12,alignItems:'center',flexWrap:'wrap'}}>
            <div>
              <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>Мөр тус бурийн оноо</label>
              <input type="number" min={1} max={20} value={sec2Score} onChange={e=>setSec2Score(parseInt(e.target.value)||5)}
                style={{width:100,padding:'8px 12px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none'}} />
            </div>
            <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
              {SEC2_SUBS.map((sub,si)=>(
                <label key={sub} style={{display:'flex',alignItems:'center',gap:4,cursor:'pointer',fontSize:13,fontWeight:600,padding:'6px 10px',background:sec2EnabledSubs[si]?'#dcfce7':'#f1f5f9',borderRadius:8,border:'1px solid '+(sec2EnabledSubs[si]?'#86efac':'#e2e8f0')}}>
                  <input type="checkbox" checked={!!sec2EnabledSubs[si]} onChange={e=>{const n=[...sec2EnabledSubs];n[si]=e.target.checked;setSec2EnabledSubs(n);}} style={{width:14,height:14}} />
                  {sub}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
        <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:12}}>2. Зөв хариулт, оноо, сэдэв</div>
        <div style={{display:'flex',gap:12,marginBottom:16,flexWrap:'wrap'}}>
          <div style={{display:'flex',gap:6,alignItems:'center'}}>
            <span style={{fontSize:13,fontWeight:600,color:'#374151'}}>Бүгдэд оноо:</span>
            <input type="number" min={1} max={10} value={bulkScore} onChange={e=>setBulkScore(parseInt(e.target.value)||1)}
              style={{width:60,padding:'6px 10px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:13,outline:'none'}} />
            <button onClick={()=>setScores(Array(cnt).fill(bulkScore))}
              style={{padding:'6px 12px',background:'#dbeafe',border:'none',borderRadius:8,fontWeight:700,fontSize:12,color:'#1d4ed8',cursor:'pointer'}}>Хэрэглэх</button>
          </div>
          <div style={{display:'flex',gap:6,alignItems:'center'}}>
            <span style={{fontSize:13,fontWeight:600,color:'#374151'}}>Бүгдэд сэдэв:</span>
            <select value={bulkTopic} onChange={e=>setBulkTopic(e.target.value)}
              style={{padding:'6px 10px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:13,outline:'none'}}>
              {TOPICS.map(t=><option key={t}>{t}</option>)}
            </select>
            <button onClick={()=>setTopics(Array(cnt).fill(bulkTopic))}
              style={{padding:'6px 12px',background:'#dcfce7',border:'none',borderRadius:8,fontWeight:700,fontSize:12,color:'#16a34a',cursor:'pointer'}}>Хэрэглэх</button>
          </div>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(340px,1fr))',gap:6}}>
          {Array.from({length:cnt},(_,i)=>(
            <div key={i} style={{display:'flex',alignItems:'center',gap:6,padding:'7px 10px',background:'#f8fafc',borderRadius:8,border:'1px solid #e2e8f0'}}>
              <span style={{fontSize:11,fontWeight:700,color:'#94a3b8',minWidth:26,textAlign:'right'}}>D{i+1}</span>
              <div style={{display:'flex',gap:2}}>
                {SEC1_CHOICES.map(c=>(
                  <button key={c} onClick={()=>setKeys(k=>{const n=[...k];n[i]=c;return n;})}
                    style={{width:28,height:28,borderRadius:6,border:'none',fontWeight:700,fontSize:12,cursor:'pointer',background:keys[i]===c?'#7c3aed':'#e2e8f0',color:keys[i]===c?'white':'#64748b'}}>{c}</button>
                ))}
              </div>
              <input type="number" min={1} max={10} value={scores[i]} onChange={e=>setScores(s=>{const n=[...s];n[i]=parseInt(e.target.value)||1;return n;})}
                style={{width:44,padding:'4px 6px',border:'1px solid #e2e8f0',borderRadius:6,fontSize:12,outline:'none',textAlign:'center'}} />
              <button onClick={()=>setTopics(t=>{const n=[...t];n[i]=TOPICS[(TOPICS.indexOf(t[i])+1)%TOPICS.length];return n;})}
                style={{flex:1,padding:'4px 8px',border:'none',borderRadius:8,fontWeight:700,fontSize:11,cursor:'pointer',background:TOPIC_COLORS[TOPICS.indexOf(topics[i])]+'22',color:TOPIC_COLORS[TOPICS.indexOf(topics[i])],whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
                {topics[i]}
              </button>
            </div>
          ))}
        </div>
      </div>
      {useSec2&&(
        <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
          <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:12}}>3. 2-р хэсгийн зөв хариулт</div>
          {SEC2_SUBS.filter((_,i)=>sec2EnabledSubs[i]).map(sub=>(
            <div key={sub} style={{marginBottom:16}}>
              <div style={{fontWeight:700,fontSize:14,color:'#7c3aed',marginBottom:8}}>Дэд хэсэг {sub}</div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:6}}>
                {SEC2_ROWS.map(row=>(
                  <div key={row} style={{display:'flex',alignItems:'center',gap:4}}>
                    <span style={{fontSize:12,fontWeight:700,color:'#94a3b8',minWidth:14}}>{row}</span>
                    <input type="text" maxLength={1} value={sec2Keys[sub]?.[row]||''} onChange={e=>{const v=e.target.value.replace(/[^0-9]/g,'');setSec2Keys(k=>({...k,[sub]:{...k[sub],[row]:v}}));}}
                      placeholder="0-9" style={{width:'100%',padding:'6px 8px',border:'1px solid #e2e8f0',borderRadius:6,fontSize:13,outline:'none',textAlign:'center'}} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <button onClick={handleSave} style={{width:'100%',padding:'14px',background:'linear-gradient(135deg,#dc2626,#ef4444)',color:'white',border:'none',borderRadius:12,fontSize:16,fontWeight:800,cursor:'pointer'}}>
        Шалгалт Хадгалах
      </button>
    </div>
  );
}

// ── Upload Page ───────────────────────────────────────────
function UploadPage({exam, students, onAddStudent}) {
  const [name,setName]=useState('');
  const [code,setCode]=useState('');
  const [mode,setMode]=useState(null); // null | 'ai' | 'manual'
  const [imgData,setImgData]=useState(null);
  const [imgMime,setImgMime]=useState(null);
  const [analyzing,setAnalyzing]=useState(false);
  const [err,setErr]=useState('');
  const [det,setDet]=useState(null);
  const [scored,setScored]=useState(null);
  const [showCamera,setShowCamera]=useState(false);
  const fileRef=useRef();

  if (!exam) return (
    <div style={{maxWidth:900,margin:'0 auto',padding:'24px 20px',textAlign:'center',color:'#94a3b8',paddingTop:80}}>
      <div style={{fontSize:16,fontWeight:600}}>Эхлээд шалгалт сонгоно уу</div>
    </div>
  );

  function handleFile(file) {
    if (!file||!file.type.startsWith('image/')) return;
    setImgMime(file.type);
    const r=new FileReader();
    r.onload=e=>{ setImgData(e.target.result.split(',')[1]); setDet(null); setScored(null); setErr(''); };
    r.readAsDataURL(file);
  }

  async function handleAnalyze() {
    if (!imgData) return;
    setAnalyzing(true); setErr('');
    try {
      const sec2en={};
      SEC2_SUBS.forEach((s)=>{ sec2en[s]=exam.sec2Config?.[s]?._enabled||false; });
      const enabledSubs = SEC2_SUBS.filter(s=>sec2en[s]);
      const d = await analyzeSheet(imgData, imgMime, {
        n: exam.sec1Count,
        useSec2: exam.useSec2 && enabledSubs.length > 0,
        enabledSubs,
      });
      setDet(d);
      const vExam = { ...exam, sec2Config: exam.sec2Config||{}, sec2Enabled: sec2en };
      setScored(calcScore(d, vExam));
    } catch(e) { setErr(e.message); }
    setAnalyzing(false);
  }

  // Build empty manual scored from exam key
  function startManual() {
    const sec2en={};
    SEC2_SUBS.forEach(s=>{ sec2en[s]=exam.sec2Config?.[s]?._enabled||false; });
    const sec1Results = (exam.sec1Key||[]).map((key,i)=>({q:i+1,sel:'BLANK',key,st:'blank',pts:0,max:exam.sec1Scores?.[i]||1}));
    const sec2Results={};
    SEC2_SUBS.forEach(sub=>{
      if(!sec2en[sub]) return;
      sec2Results[sub]={};
      SEC2_ROWS.forEach(row=>{
        const kv=exam.sec2Config?.[sub]?.[row];
        if(kv===undefined||kv===null||kv==='') return;
        sec2Results[sub][row]={sel:'BLANK',key:kv,st:'blank',pts:0,max:exam.sec2Score||5};
      });
    });
    const rawMax=(exam.sec1Scores||[]).reduce((s,v)=>s+v,0)+
      Object.values(sec2Results).flatMap(r=>Object.values(r)).reduce((s,r)=>s+r.max,0);
    setScored({correct:0,wrong:0,blank:exam.sec1Count,rawEarned:0,rawMax,scaled:0,grade:eyeshGrade(0),sec1Results,sec2Results,needsReview:false});
    setMode('manual');
  }

  async function handleSave() {
    if (!scored||!name.trim()) return alert('Нэр оруулна уу');
    const student = {
      id:uid(), examId:exam.id, name:name.trim(), code:code.trim(),
      version:det?.version||'—', ...scored,
      submittedAt:new Date().toISOString()
    };
    await onAddStudent(student);
    setName(''); setCode(''); setImgData(null); setDet(null); setScored(null); setMode(null);
  }

  return (
    <div style={{maxWidth:900,margin:'0 auto',padding:'24px 20px'}}>
      {/* Student info */}
      <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
        <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>Сурагчийн мэдээлэл</div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:12}}>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>Нэр</label>
            <input value={name} onChange={e=>setName(e.target.value)} placeholder="Сурагчийн нэр"
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none',boxSizing:'border-box'}} />
          </div>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:'#374151',display:'block',marginBottom:4}}>Код / ID</label>
            <input value={code} onChange={e=>setCode(e.target.value)} placeholder="Сурагчийн код"
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none',boxSizing:'border-box'}} />
          </div>
        </div>
      </div>

      {/* Mode selector */}
      {!scored&&(
        <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
          <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>Хариулт оруулах арга</div>
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:12}}>
            <button onClick={()=>setMode('ai')}
              style={{padding:'22px 16px',background:mode==='ai'?'linear-gradient(135deg,#7c3aed,#a855f7)':'#f8fafc',
                color:mode==='ai'?'white':'#374151',border:'2px solid '+(mode==='ai'?'#7c3aed':'#e2e8f0'),
                borderRadius:14,fontWeight:700,fontSize:15,cursor:'pointer',textAlign:'center'}}>
              <div style={{fontSize:28,marginBottom:6}}>🤖</div>
              AI-аар шинжлэх
              <div style={{fontSize:12,fontWeight:400,marginTop:4,opacity:.8}}>Зураг оруулж автоматаар уншуулна</div>
            </button>
            <button onClick={startManual}
              style={{padding:'22px 16px',background:mode==='manual'?'linear-gradient(135deg,#0369a1,#0ea5e9)':'#f8fafc',
                color:mode==='manual'?'white':'#374151',border:'2px solid '+(mode==='manual'?'#0369a1':'#e2e8f0'),
                borderRadius:14,fontWeight:700,fontSize:15,cursor:'pointer',textAlign:'center'}}>
              <div style={{fontSize:28,marginBottom:6}}>✏️</div>
              Нөхөж оруулах
              <div style={{fontSize:12,fontWeight:400,marginTop:4,opacity:.8}}>Гараар дасгал бүрийн хариулт сонгоно</div>
            </button>
          </div>
        </div>
      )}

      {/* AI mode — image upload */}
      {mode==='ai'&&!scored&&(
        <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
          <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>Хариулт хуудасны зураг</div>
          {showCamera&&<CameraCapture onCapture={(data,mime)=>{setImgData(data);setImgMime(mime);setShowCamera(false);setDet(null);setScored(null);}} onClose={()=>setShowCamera(false)}/>}
          {!imgData?(
            <div>
              <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:10}}>
                <button onClick={()=>setShowCamera(true)}
                  style={{padding:'18px',background:'linear-gradient(135deg,#7c3aed,#a855f7)',color:'white',border:'none',borderRadius:12,fontWeight:700,fontSize:14,cursor:'pointer'}}>
                  📷 Camera
                </button>
                <button onClick={()=>fileRef.current.click()}
                  style={{padding:'18px',background:'linear-gradient(135deg,#0369a1,#0ea5e9)',color:'white',border:'none',borderRadius:12,fontWeight:700,fontSize:14,cursor:'pointer'}}>
                  🖼️ Файл сонгох
                </button>
              </div>
              <input ref={fileRef} type="file" accept="image/*" style={{display:'none'}} onChange={e=>handleFile(e.target.files[0])} />
            </div>
          ):(
            <div>
              <img src={`data:${imgMime};base64,${imgData}`} style={{width:'100%',maxHeight:400,objectFit:'contain',borderRadius:8,marginBottom:12}} />
              <div style={{display:'flex',gap:8}}>
                <button onClick={handleAnalyze} disabled={analyzing}
                  style={{flex:1,padding:'12px',background:'linear-gradient(135deg,#7c3aed,#a855f7)',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:14,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
                  {analyzing&&<Spinner/>} AI-аар Шинжлэх
                </button>
                <button onClick={()=>{setImgData(null);setDet(null);setScored(null);}}
                  style={{padding:'12px 20px',background:'#fee2e2',color:'#dc2626',border:'none',borderRadius:10,fontWeight:700,cursor:'pointer'}}>Устгах</button>
              </div>
            </div>
          )}
          {err&&<div style={{color:'#dc2626',fontSize:13,background:'#fef2f2',padding:'10px 14px',borderRadius:8,border:'1px solid #fecaca',marginTop:10}}>
            <pre style={{margin:0,whiteSpace:'pre-wrap',wordBreak:'break-all'}}>{err}</pre>
          </div>}
        </div>
      )}

      {/* Results panel */}
      {scored&&(
        <ScoredPanel
          scored={scored}
          exam={exam}
          onSave={handleSave}
          onUpdateScored={setScored}
          onReset={()=>{setScored(null);setImgData(null);setDet(null);setMode(null);}}
        />
      )}
    </div>
  );
}

// ── Board Page ────────────────────────────────────────────
function BoardPage({exam, students, onDeleteStudent, onExportExcel}) {
  if (!exam) return <div style={{textAlign:'center',padding:80,color:'#94a3b8',fontWeight:600}}>Шалгалт сонгоно уу</div>;
  const sorted=[...students].sort((a,b)=>b.scaled-a.scaled);
  return (
    <div style={{maxWidth:1200,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:20}}>
        <h1 style={{margin:0,fontSize:22,fontWeight:800}}>{exam.title} — Жагсаалт</h1>
        <button onClick={()=>onExportExcel(exam,students)} style={{padding:'10px 16px',background:'linear-gradient(135deg,#16a34a,#22c55e)',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>
          Excel татах
        </button>
      </div>
      {sorted.length===0?(
        <div style={{background:'white',borderRadius:12,padding:'44px',textAlign:'center',color:'#94a3b8'}}>Одоохондоо сурагч байхгүй</div>
      ):(
        <div style={{background:'white',borderRadius:12,overflow:'hidden',boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <table style={{width:'100%',borderCollapse:'collapse'}}>
            <thead>
              <tr style={{background:'#f8fafc',borderBottom:'2px solid #e2e8f0'}}>
                {['#','Нэр','Код','Хув.','Зөв','Буруу','Хоосон','Raw','ЭЕШ','Зэрэглэл',''].map(h=>(
                  <th key={h} style={{padding:'10px 14px',textAlign:'left',fontSize:12,fontWeight:700,color:'#64748b'}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((s,i)=>{
                const g=eyeshGrade(s.scaled);
                return (
                  <tr key={s.id} style={{borderBottom:'1px solid #f1f5f9'}}>
                    <td style={{padding:'10px 14px',fontSize:13,color:'#94a3b8'}}>{i+1}</td>
                    <td style={{padding:'10px 14px',fontSize:14,fontWeight:700}}>{s.name}</td>
                    <td style={{padding:'10px 14px',fontSize:13,color:'#64748b'}}>{s.code}</td>
                    <td style={{padding:'10px 14px',fontSize:13}}>{s.version}</td>
                    <td style={{padding:'10px 14px',fontSize:13,color:'#16a34a',fontWeight:600}}>{s.correct}</td>
                    <td style={{padding:'10px 14px',fontSize:13,color:'#dc2626',fontWeight:600}}>{s.wrong}</td>
                    <td style={{padding:'10px 14px',fontSize:13,color:'#94a3b8'}}>{s.blank}</td>
                    <td style={{padding:'10px 14px',fontSize:13}}>{s.rawEarned}/{s.rawMax}</td>
                    <td style={{padding:'10px 14px',fontSize:16,fontWeight:800,color:g.c}}>{s.scaled}</td>
                    <td style={{padding:'10px 14px'}}><Badge color={g.c}>{g.g} — {g.l}</Badge></td>
                    <td style={{padding:'10px 14px'}}>
                      <button onClick={()=>confirm(s.name+' устгах уу?')&&onDeleteStudent(s.id)}
                        style={{padding:'3px 8px',background:'#fee2e2',border:'none',borderRadius:6,fontSize:11,color:'#dc2626',cursor:'pointer'}}>Устгах</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Analytics Page ────────────────────────────────────────
function AnalyticsPage({exam, students, onExportAnalytics}) {
  if (!exam||!students.length) return <div style={{textAlign:'center',padding:80,color:'#94a3b8',fontWeight:600}}>Дүн шинжилгээнд хангалттай өгөгдөл байхгүй</div>;
  const n=students.length, ss=students.map(s=>s.scaled);
  const avg=(ss.reduce((a,b)=>a+b,0)/n).toFixed(1);
  const pass=students.filter(s=>s.scaled>=60).length;
  const sorted=[...ss].sort((a,b)=>a-b);
  const median=sorted[Math.floor(n/2)];
  const grades=['A','B','C','D','E','F'];
  const gradeLabels=['Онц','Сайн','Дунд сайн','Хангалттай','Хангалтгүй','Тэнцээгүй'];
  const gradeColors=['#15803d','#1d4ed8','#0369a1','#d97706','#ea580c','#dc2626'];
  const gradeCounts=grades.map(g=>students.filter(s=>s.grade?.g===g).length);

  // Topic analysis
  const topicMap={};
  exam.sec1Key?.forEach((_,i)=>{
    const t=exam.topics?.[i]||'Бусад';
    if(!topicMap[t]) topicMap[t]={total:0,correct:0};
    topicMap[t].total+=n;
    students.forEach(s=>{if(s.sec1Results?.[i]?.st==='ok') topicMap[t].correct++;});
  });

  return (
    <div style={{maxWidth:1200,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:20}}>
        <h1 style={{margin:0,fontSize:22,fontWeight:800}}>Дүн Шинжилгээ</h1>
        <button onClick={()=>onExportAnalytics(exam,students)} style={{padding:'10px 14px',background:'linear-gradient(135deg,#16a34a,#22c55e)',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>
          Анализ Excel татах
        </button>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(160px,1fr))',gap:12,marginBottom:20}}>
        {[['Нийт сурагч',n,'#dc2626'],['Дундаж ЭЕШ',avg,eyeshGrade(pf(avg)).c],['Медиан',median,'#7c3aed'],['Тэнцсэн',pass+'/'+n,'#16a34a'],['Тэнцэх %',n?+(pass/n*100).toFixed(1):0,'#f97316']].map(([l,v,c])=>(
          <div key={l} style={{background:'white',borderRadius:12,padding:'16px 18px',boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
            <div style={{fontSize:26,fontWeight:900,color:c}}>{v}</div>
            <div style={{fontSize:12,color:'#94a3b8',marginTop:4}}>{l}</div>
          </div>
        ))}
      </div>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:16,marginBottom:16}}>
        <div style={{background:'white',borderRadius:12,padding:20,boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <div style={{fontWeight:700,fontSize:14,marginBottom:12}}>Зэрэглэлийн тархалт</div>
          {grades.map((g,i)=>{
            const cnt=gradeCounts[i];
            const pct=n?+(cnt/n*100).toFixed(1):0;
            return (
              <div key={g} style={{marginBottom:8}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:3}}>
                  <span style={{fontWeight:600}}>{g} — {gradeLabels[i]}</span>
                  <span style={{color:'#64748b'}}>{cnt} ({pct}%)</span>
                </div>
                <div style={{height:8,background:'#f1f5f9',borderRadius:4,overflow:'hidden'}}>
                  <div style={{height:'100%',background:gradeColors[i],width:pct+'%',borderRadius:4,transition:'width .3s'}} />
                </div>
              </div>
            );
          })}
        </div>
        <div style={{background:'white',borderRadius:12,padding:20,boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <div style={{fontWeight:700,fontSize:14,marginBottom:12}}>Сэдвийн амжилт</div>
          {Object.entries(topicMap).map(([t,d])=>{
            const pct=d.total?+(d.correct/d.total*100).toFixed(1):0;
            const ci=TOPICS.indexOf(t);
            return (
              <div key={t} style={{marginBottom:8}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:3}}>
                  <span style={{fontWeight:600}}>{t}</span>
                  <span style={{color:'#64748b'}}>{pct}%</span>
                </div>
                <div style={{height:8,background:'#f1f5f9',borderRadius:4,overflow:'hidden'}}>
                  <div style={{height:'100%',background:TOPIC_COLORS[ci>=0?ci:7],width:pct+'%',borderRadius:4}} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Material Page ─────────────────────────────────────────
function MaterialPage({onPrefill}) {
  const [subject,setSubject]=useState(SUBJECTS[0]);
  const [cnt,setCnt]=useState(36);
  const [useSec2,setUseSec2]=useState(false);
  const [fileData,setFileData]=useState(null);
  const [fileType,setFileType]=useState(null);
  const [fileName,setFileName]=useState('');
  const [analyzing,setAnalyzing]=useState(false);
  const [err,setErr]=useState('');
  const [result,setResult]=useState(null);
  const fileRef=useRef();

  function loadFile(file) {
    if (!file) return;
    const isPdf=file.name.toLowerCase().endsWith('.pdf')||file.type==='application/pdf';
    const ft=isPdf?'application/pdf':file.type;
    setFileType(ft); setFileName(file.name);
    const r=new FileReader();
    r.onload=e=>{ setFileData(e.target.result.split(',')[1]); setErr(''); setResult(null); };
    r.readAsDataURL(file);
  }

  async function handleAnalyze() {
    if (!fileData) return;
    setAnalyzing(true); setErr('');
    try {
      const res = await analyzeMaterial(fileData, fileType, {n:cnt,subject,useSec2,sec2subs:[true,true,true,true],sec2rows:SEC2_ROWS});
      setResult(res);
    } catch(e) { setErr(e.message); }
    setAnalyzing(false);
  }

  function handleUsePrefill(version) {
    if (!result) return;
    const sec1 = result.section1?.[version]||[];
    const keys = Array.from({length:cnt},(_,i)=>sec1.find(q=>q.q===i+1)?.answer||'A');
    const prefill = {
      sec1Key:keys, sec1Count:cnt, subject,
      useSec2, sec2Score:result.sec2_score_per_row||5,
      sec1Scores:Array.from({length:cnt},(_,i)=>{const s=result.scores?.find(s=>s.q===i+1);return s?.score||2;}),
      topics:Array.from({length:cnt},(_,i)=>{const s=result.scores?.find(s=>s.q===i+1);return TOPICS.includes(s?.topic)?s.topic:TOPICS[0];}),
    };
    onPrefill(prefill);
  }

  return (
    <div style={{maxWidth:900,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
        <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>1. Шалгалтын тохиргоо</div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr auto',gap:12,alignItems:'end'}}>
          <div>
            <label style={{fontSize:13,fontWeight:600,display:'block',marginBottom:4}}>Хичээл</label>
            <select value={subject} onChange={e=>setSubject(e.target.value)}
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none'}}>
              {SUBJECTS.map(s=><option key={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label style={{fontSize:13,fontWeight:600,display:'block',marginBottom:4}}>1-р хэсэг дасгал</label>
            <input type="number" min={1} max={36} value={cnt} onChange={e=>setCnt(parseInt(e.target.value)||36)}
              style={{width:'100%',padding:'10px 14px',border:'2px solid #e2e8f0',borderRadius:10,fontSize:14,outline:'none',boxSizing:'border-box'}} />
          </div>
          <div style={{paddingBottom:2}}>
            <label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:14,fontWeight:600}}>
              <input type="checkbox" checked={useSec2} onChange={e=>setUseSec2(e.target.checked)} style={{width:16,height:16}} />
              2-р хэсэг
            </label>
          </div>
        </div>
      </div>

      <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)',marginBottom:16}}>
        <div style={{fontWeight:800,fontSize:16,color:'#1e293b',marginBottom:16}}>2. Материалын файл оруулах</div>
        {fileData?(
          <div style={{background:'#f0fdf4',border:'1px solid #86efac',borderRadius:10,padding:'12px 16px',display:'flex',alignItems:'center',gap:12,marginBottom:12}}>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,color:'#15803d'}}>{fileName}</div>
              <div style={{fontSize:12,color:'#16a34a'}}>{fileType==='application/pdf'?'PDF':'Зураг'}</div>
            </div>
            <button onClick={()=>{setFileData(null);setFileType(null);setFileName('');setResult(null);}}
              style={{padding:'4px 12px',background:'#fee2e2',border:'none',borderRadius:6,fontSize:12,color:'#dc2626',cursor:'pointer'}}>Устгах</button>
          </div>
        ):(
          <div onClick={()=>fileRef.current.click()} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();loadFile(e.dataTransfer.files[0]);}}
            style={{border:'2px dashed #e2e8f0',borderRadius:12,padding:'40px 20px',textAlign:'center',cursor:'pointer',color:'#94a3b8',marginBottom:12}}>
            <div style={{fontSize:14,fontWeight:600}}>PDF эсвэл зураг чирж тавих</div>
            <input ref={fileRef} type="file" accept=".pdf,image/*" style={{display:'none'}} onChange={e=>loadFile(e.target.files[0])} />
          </div>
        )}
        {err&&<div style={{color:'#dc2626',fontSize:13,background:'#fef2f2',padding:'10px 14px',borderRadius:8,border:'1px solid #fecaca',marginBottom:12}}>
          <pre style={{margin:0,whiteSpace:'pre-wrap',wordBreak:'break-all',fontSize:11}}>{err}</pre>
        </div>}
        <button onClick={handleAnalyze} disabled={!fileData||analyzing}
          style={{width:'100%',padding:'13px',background:'linear-gradient(135deg,#7c3aed,#a855f7)',color:'white',border:'none',borderRadius:12,fontSize:15,fontWeight:700,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:8,opacity:(!fileData||analyzing)?.6:1}}>
          {analyzing&&<Spinner/>} AI-аар Хариулт Бодох
        </button>
      </div>

      {result&&(
        <div style={{background:'white',borderRadius:16,padding:24,boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <div style={{fontWeight:800,fontSize:16,marginBottom:16}}>Хариулт — {result.versions_found?.join(', ')}</div>
          {result.versions_found?.map(v=>(
            <div key={v} style={{marginBottom:20}}>
              <div style={{fontWeight:700,fontSize:14,color:'#7c3aed',marginBottom:8}}>Хувилбар {v}</div>
              <div style={{display:'flex',flexWrap:'wrap',gap:4,marginBottom:8}}>
                {(result.section1?.[v]||[]).map(q=>(
                  <div key={q.q} style={{background:q.confidence>=80?'#f0fdf4':q.confidence>=60?'#fef3c7':'#fef2f2',border:'1px solid #e2e8f0',borderRadius:6,padding:'3px 8px',fontSize:12}}>
                    <span style={{color:'#94a3b8'}}>D{q.q}</span> <span style={{fontWeight:700}}>{q.answer}</span>
                  </div>
                ))}
              </div>
              <button onClick={()=>handleUsePrefill(v)}
                style={{padding:'8px 20px',background:'#dc2626',color:'white',border:'none',borderRadius:8,fontWeight:700,fontSize:13,cursor:'pointer'}}>
                Хувилбар {v} ашиглан шалгалт үүсгэх
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


// ── Student Accounts Page ─────────────────────────────────
function StudentAccountsPage() {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bulkText, setBulkText] = useState('');
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState('');
  const [singleCode, setSingleCode] = useState('');
  const [singleName, setSingleName] = useState('');
  const [singleClass, setSingleClass] = useState('');

  useEffect(()=>{ loadAccounts(); },[]);

  async function loadAccounts() {
    setLoading(true);
    try { setAccounts(await apiFetch('/api/student-accounts')); } catch(e) {}
    setLoading(false);
  }

  async function handleBulkAdd() {
    const lines = bulkText.trim().split('\n').map(l=>l.trim()).filter(Boolean);
    if (!lines.length) return;
    setAdding(true); setMsg('');
    const items = lines.map(l=>{
      const parts = l.split(/[,\t]+/);
      return { id:uid(), code:parts[0]?.trim(), name:parts[1]?.trim()||'', class:parts[2]?.trim()||'', createdAt:new Date().toISOString() };
    }).filter(i=>i.code);
    try {
      await apiFetch('/api/student-accounts', {method:'POST', body:items});
      setMsg(items.length+' сурагч нэмэгдлээ');
      setBulkText('');
      loadAccounts();
    } catch(e) { setMsg('Алдаа: '+e.message); }
    setAdding(false);
  }

  async function handleSingleAdd() {
    if (!singleCode.trim()) return;
    setAdding(true);
    try {
      await apiFetch('/api/student-accounts', {method:'POST', body:{id:uid(), code:singleCode.trim(), name:singleName.trim(), class:singleClass.trim(), createdAt:new Date().toISOString()}});
      setSingleCode(''); setSingleName(''); setSingleClass('');
      loadAccounts();
    } catch(e) { setMsg('Алдаа: '+e.message); }
    setAdding(false);
  }

  async function handleDelete(id) {
    if (!confirm('Устгах уу?')) return;
    await apiFetch('/api/student-accounts/'+id, {method:'DELETE'});
    setAccounts(a=>a.filter(x=>x.id!==id));
  }

  return (
    <div style={{maxWidth:900,margin:'0 auto',padding:'24px 20px'}}>
      <div style={{fontWeight:800,fontSize:20,color:'#1e293b',marginBottom:20}}>Сурагчийн бүртгэл</div>
      <div style={{background:'#dbeafe',border:'1px solid #93c5fd',borderRadius:12,padding:'12px 16px',marginBottom:16,fontSize:13,color:'#1d4ed8'}}>
        Сурагчид <strong>/student</strong> хуудсаар орж кодоороо нэвтэрч шалгалтаа өгнө.
      </div>

      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:16,marginBottom:16}}>
        <div style={{background:'white',borderRadius:16,padding:20,boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <div style={{fontWeight:700,fontSize:15,marginBottom:12}}>Нэг сурагч нэмэх</div>
          <input value={singleCode} onChange={e=>setSingleCode(e.target.value)} placeholder="Код (заавал)"
            style={{width:'100%',padding:'9px 12px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:14,outline:'none',marginBottom:8,boxSizing:'border-box'}} />
          <input value={singleName} onChange={e=>setSingleName(e.target.value)} placeholder="Нэр (заавал биш)"
            style={{width:'100%',padding:'9px 12px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:14,outline:'none',marginBottom:8,boxSizing:'border-box'}} />
          <input value={singleClass} onChange={e=>setSingleClass(e.target.value)} placeholder="Анги (заавал биш)"
            style={{width:'100%',padding:'9px 12px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:14,outline:'none',marginBottom:10,boxSizing:'border-box'}} />
          <button onClick={handleSingleAdd} disabled={adding}
            style={{width:'100%',padding:'10px',background:'#dc2626',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>
            Нэмэх
          </button>
        </div>

        <div style={{background:'white',borderRadius:16,padding:20,boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
          <div style={{fontWeight:700,fontSize:15,marginBottom:4}}>Олноор нэмэх</div>
          <div style={{fontSize:12,color:'#94a3b8',marginBottom:8}}>Нэг мөрт нэг сурагч: код, нэр, анги (таслалаар)</div>
          <textarea value={bulkText} onChange={e=>setBulkText(e.target.value)}
            placeholder={"S001, Болд, 12А\nS002, Номун, 12Б\nS003"}
            style={{width:'100%',height:100,padding:'9px 12px',border:'2px solid #e2e8f0',borderRadius:8,fontSize:13,outline:'none',resize:'vertical',marginBottom:10,boxSizing:'border-box'}} />
          <button onClick={handleBulkAdd} disabled={adding}
            style={{width:'100%',padding:'10px',background:'#7c3aed',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer'}}>
            {adding?'Нэмж байна...':'Бүгдийг нэмэх'}
          </button>
        </div>
      </div>

      {msg && <div style={{background:'#f0fdf4',border:'1px solid #86efac',borderRadius:8,padding:'10px 14px',marginBottom:12,fontSize:13,color:'#15803d'}}>{msg}</div>}

      <div style={{background:'white',borderRadius:12,overflow:'hidden',boxShadow:'0 1px 4px rgba(0,0,0,.08)'}}>
        <div style={{padding:'14px 18px',borderBottom:'1px solid #f1f5f9',fontWeight:700,fontSize:14,display:'flex',justifyContent:'space-between'}}>
          <span>Нийт: {accounts.length} сурагч</span>
        </div>
        {loading ? <div style={{padding:40,textAlign:'center'}}><Spinner/></div> :
        accounts.length===0 ? <div style={{padding:40,textAlign:'center',color:'#94a3b8'}}>Бүртгэлтэй сурагч байхгүй</div> : (
          <table style={{width:'100%',borderCollapse:'collapse'}}>
            <thead>
              <tr style={{background:'#f8fafc'}}>
                {['#','Код','Нэр','Анги',''].map(h=><th key={h} style={{padding:'10px 14px',textAlign:'left',fontSize:12,fontWeight:700,color:'#64748b'}}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a,i)=>(
                <tr key={a.id} style={{borderTop:'1px solid #f1f5f9'}}>
                  <td style={{padding:'10px 14px',fontSize:13,color:'#94a3b8'}}>{i+1}</td>
                  <td style={{padding:'10px 14px',fontWeight:800,fontSize:14,color:'#dc2626'}}>{a.code}</td>
                  <td style={{padding:'10px 14px',fontSize:14}}>{a.name||'—'}</td>
                  <td style={{padding:'10px 14px',fontSize:13,color:'#64748b'}}>{a.class||'—'}</td>
                  <td style={{padding:'10px 14px'}}>
                    <button onClick={()=>handleDelete(a.id)}
                      style={{padding:'3px 10px',background:'#fee2e2',border:'none',borderRadius:6,fontSize:11,color:'#dc2626',cursor:'pointer'}}>Устгах</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────
// MAIN APP
// ─────────────────────────────────────────────────────────
export default function App() {
  const [authed, setAuthed] = useState(false);
  const [page, setPage] = useState('home');
  const [exams, setExams] = useState([]);
  const [students, setStudents] = useState([]);
  const [currentExam, setCurrentExam] = useState(null);
  const [loading, setLoading] = useState(true);
  const [prefill, setPrefill] = useState(null);

  useEffect(() => {
    const token = getToken();
    if (token) { setAuthed(true); loadData(); }
    else setLoading(false);
  }, []);

  async function loadData() {
    setLoading(true);
    try {
      const [ex, st] = await Promise.all([apiFetch('/api/exams'), apiFetch('/api/students')]);
      setExams(ex);
      setStudents(st);
      if (ex.length) setCurrentExam(cur => cur ? ex.find(e=>e.id===cur.id)||ex[0] : ex[0]);
    } catch(e) { console.error('loadData error:', e); }
    setLoading(false);
  }

  async function handleAddExam(exam) {
    const created = await apiFetch('/api/exams', {method:'POST', body:exam});
    setExams(ex=>[created,...ex]);
    setCurrentExam(created);
    setPage('home');
    setPrefill(null);
  }

  async function handleDeleteExam(id) {
    await apiFetch('/api/exams/'+id, {method:'DELETE'});
    setExams(ex=>ex.filter(e=>e.id!==id));
    setStudents(st=>st.filter(s=>s.examId!==id));
    setCurrentExam(cur=>cur?.id===id?null:cur);
  }

  async function handleAddStudent(student) {
    const created = await apiFetch('/api/students', {method:'POST', body:student});
    setStudents(st=>[...st, created]);
  }

  async function handleDeleteStudent(id) {
    await apiFetch('/api/students/'+id, {method:'DELETE'});
    setStudents(st=>st.filter(s=>s.id!==id));
  }

  function handlePrefill(p) {
    setPrefill(p);
    setPage('create');
  }

  if (!authed) return <LoginPage onLogin={()=>{setAuthed(true);loadData();}} />;
  if (loading) return <div style={{display:'flex',alignItems:'center',justifyContent:'center',height:'100vh'}}><Spinner/></div>;

  const examStudents = students.filter(s=>s.examId===currentExam?.id);

  return (
    <>
      <Head>
        <title>EYESH Checker</title>
        <meta name="viewport" content="width=device-width,initial-scale=1" />
      </Head>
      <style>{`
        *{box-sizing:border-box;margin:0;padding:0;}
        body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f1f5f9;min-height:100vh;}
        @keyframes spin{to{transform:rotate(360deg)}}
        button:hover{opacity:.9;}
        input,select{font-family:inherit;}
        table{font-family:inherit;}
      `}</style>
      <header style={{background:'white',borderBottom:'1px solid #e2e8f0',position:'sticky',top:0,zIndex:100,boxShadow:'0 2px 8px rgba(0,0,0,.06)'}}>
        <div style={{maxWidth:1200,margin:'0 auto',padding:'0 20px',display:'flex',alignItems:'center',gap:12,height:60}}>
          <div style={{display:'flex',alignItems:'center',gap:10,flexShrink:0}}>
            <div style={{width:38,height:38,borderRadius:10,background:'linear-gradient(135deg,#7f1d1d,#dc2626)',display:'flex',alignItems:'center',justifyContent:'center',color:'white',fontWeight:900,fontSize:16}}>E</div>
            <div>
              <div style={{fontSize:14,fontWeight:900,color:'#1e293b',lineHeight:1}}>EYESH Checker</div>
              <div style={{fontSize:10,color:'#94a3b8'}}>EYESH Шалгагч</div>
            </div>
          </div>
          <nav style={{display:'flex',gap:2,flex:1,overflowX:'auto'}}>
            {PAGES.map(p=>(
              <button key={p.id} onClick={()=>setPage(p.id)}
                style={{padding:'8px 14px',border:'none',borderRadius:8,fontWeight:600,fontSize:13,cursor:'pointer',whiteSpace:'nowrap',background:page===p.id?'#fee2e2':'transparent',color:page===p.id?'#dc2626':'#64748b'}}>
                {p.label}
              </button>
            ))}
          </nav>
          {currentExam&&(
            <div style={{fontSize:12,color:'#dc2626',background:'#fff1f2',padding:'6px 12px',borderRadius:8,flexShrink:0,border:'1px solid #fecaca',fontWeight:600}}>
              {currentExam.title} ({examStudents.length})
            </div>
          )}
          <button onClick={()=>{localStorage.removeItem('eyesh_token');setAuthed(false);}}
            style={{padding:'6px 12px',background:'#fee2e2',border:'none',borderRadius:8,fontSize:12,color:'#dc2626',fontWeight:700,cursor:'pointer',flexShrink:0}}>
            Гарах
          </button>
        </div>
      </header>
      <main>
        {page==='home'&&<HomePage exams={exams} students={students} onSelectExam={e=>{setCurrentExam(e);}} currentExam={currentExam} onDeleteExam={handleDeleteExam} onNavigate={setPage} />}
        {page==='create'&&<CreatePage onCreated={handleAddExam} prefill={prefill} />}
        {page==='material'&&<MaterialPage onPrefill={handlePrefill} />}
        {page==='upload'&&<UploadPage exam={currentExam} students={examStudents} onAddStudent={handleAddStudent} />}
        {page==='board'&&<BoardPage exam={currentExam} students={examStudents} onDeleteStudent={handleDeleteStudent} onExportExcel={exportExcel} />}
        {page==='analytics'&&<AnalyticsPage exam={currentExam} students={examStudents} onExportAnalytics={exportAnalytics} />}
        {page==='students'&&<StudentAccountsPage />}
      </main>
      <footer style={{textAlign:'center',padding:'20px',color:'#94a3b8',fontSize:12,borderTop:'1px solid #e2e8f0',background:'white',marginTop:36}}>
        EYESH Хариулт Хуудас Шалгагч · AI Bubble Detection
      </footer>
    </>
  );
}
