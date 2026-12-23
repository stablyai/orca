import { DatabaseSync } from 'node:sqlite'

/** Orca -> Coda: update the sessions.title column Coda's own UI reads.
 *  Runs inside the reader worker; returns the number of rows changed. */
export function updateCodaSessionTitle(
  dbPath: string,
  sessionId: string,
  title: string
): { changes: number } {
  const db = new DatabaseSync(dbPath)
  try {
    const result = db
      .prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?')
      .run(title, Date.now(), sessionId)
    return { changes: Number(result.changes) }
  } finally {
    db.close()
  }
}
