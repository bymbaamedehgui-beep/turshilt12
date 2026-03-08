import { requireAuth } from '../../../lib/auth';
import { getExam, deleteExam, initDb } from '../../../lib/db';

async function handler(req, res) {
  await initDb();
  const { id } = req.query;
  if (req.method === 'GET') {
    const exam = await getExam(id);
    if (!exam) return res.status(404).json({ error: 'Олдсонгүй' });
    return res.json(exam);
  }
  if (req.method === 'DELETE') {
    await deleteExam(id);
    return res.json({ ok: true });
  }
  res.status(405).end();
}

export default requireAuth(handler);
