import type { OrchestrationDb } from '../orchestration-db'

export type SentSessionRequestReceiptKey = { callerFingerprint: string; requestId: string }

export function recordSentSessionRequestPublication(
  db: OrchestrationDb,
  { callerFingerprint, requestId }: SentSessionRequestReceiptKey,
  publication: string
): void {
  db.db
    .prepare(
      `INSERT INTO sent_session_request_publications (caller_fingerprint, request_id, publication)
       VALUES (?, ?, ?)`
    )
    .run(callerFingerprint, requestId, publication)
}

export function readSentSessionRequestPublication(
  db: OrchestrationDb,
  { callerFingerprint, requestId }: SentSessionRequestReceiptKey
): { publication: string; mailNudged: boolean } | undefined {
  const row = db.db
    .prepare(
      `SELECT publication, mail_nudged FROM sent_session_request_publications
       WHERE caller_fingerprint = ? AND request_id = ?`
    )
    .get(callerFingerprint, requestId)
  if (typeof row?.publication === 'string') {
    return { publication: row.publication, mailNudged: row.mail_nudged === 1 }
  }
  return undefined
}

export function noteSentSessionRequestMailNudged(
  db: OrchestrationDb,
  { callerFingerprint, requestId }: SentSessionRequestReceiptKey,
  publication: string
): void {
  db.db
    .prepare(
      `UPDATE sent_session_request_publications SET mail_nudged = 1
       WHERE caller_fingerprint = ? AND request_id = ? AND publication = ? AND mail_nudged = 0`
    )
    .run(callerFingerprint, requestId, publication)
}

export function retireSentSessionRequestPublication(
  db: OrchestrationDb,
  { callerFingerprint, requestId }: SentSessionRequestReceiptKey,
  publication: string
): void {
  db.db
    .prepare(
      `DELETE FROM sent_session_request_publications
       WHERE caller_fingerprint = ? AND request_id = ? AND publication = ?`
    )
    .run(callerFingerprint, requestId, publication)
}
