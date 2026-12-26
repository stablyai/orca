import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'

type QueueRow = { batch: string; registration: string; seq: number; runnableAt: number | null }

export async function queueRows(db: PushDatabase, registration = 'phone'): Promise<QueueRow[]> {
  const rows = await db.query(
    `SELECT batch_id, registration_id, payload_json, runnable_at FROM push_delivery_batches
    WHERE registration_id = ? ORDER BY due_at, created_at, batch_id`,
    [registration]
  )
  return rows.map((row) => ({
    batch: String(row.batch_id),
    registration: String(row.registration_id),
    seq: Number(JSON.parse(String(row.payload_json)).notificationSeq),
    runnableAt: row.runnable_at === null ? null : Number(row.runnable_at)
  }))
}

export async function headSeqs(db: PushDatabase, registration = 'phone'): Promise<number[]> {
  const rows = await queueRows(db, registration)
  return rows.filter((row) => row.runnableAt !== null).map((row) => row.seq)
}

// Registrations whose marked row is not the one that must be sent next.
export async function misplacedHeads(db: PushDatabase, now: number): Promise<unknown[]> {
  return await db.query(
    `SELECT q.registration_id, q.batch_id, q.runnable_at FROM push_delivery_batches q
    WHERE q.expires_at > ? AND (q.runnable_at IS NOT NULL) <> (q.batch_id = COALESCE(
      (SELECT l.batch_id FROM push_delivery_batches l WHERE l.registration_id = q.registration_id AND l.lease_until > ?),
      (SELECT f.batch_id FROM push_delivery_batches f WHERE f.registration_id = q.registration_id AND f.expires_at > ?
        ORDER BY f.due_at, f.created_at, f.batch_id LIMIT 1)))`,
    [now, now, now]
  )
}

// The previous revision's writes: same rows, no mark, and no registration lock around finish.
export function previousRevision(db: PushDatabase, clock: () => number) {
  return {
    insert: (id: string, registration: string, payload: unknown, dueAt = clock()) =>
      db.query(
        `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at)
        VALUES (?, 'host', ?, 'alert', ?, 'pending', ?, ?, 0, 0, ?)`,
        [id, registration, JSON.stringify(payload), dueAt, dueAt + 300_000, dueAt]
      ),
    finish: (id: string, lease: string) =>
      db.query('DELETE FROM push_delivery_batches WHERE batch_id = ? AND lease_token = ?', [
        id,
        lease
      ])
  }
}
