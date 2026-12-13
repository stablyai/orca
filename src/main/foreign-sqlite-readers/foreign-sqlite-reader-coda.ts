import type { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import type { CodaTranscriptFullResult, CodaTranscriptTailResult } from './coda-transcript-result'

/** Read one coda session's full transcript inside the reader worker. */
export function readCodaTranscriptFull(
  client: ForeignSqliteReaderClient,
  dbPath: string,
  sessionId: string
): Promise<CodaTranscriptFullResult> {
  return client.codaTranscriptFullLane.read(JSON.stringify([dbPath, sessionId]), (id) => ({
    id,
    kind: 'codaTranscriptFull',
    dbPath,
    sessionId
  }))
}

/** Read the newest `limit` messages of one coda session inside the reader worker. */
export function readCodaTranscriptTail(
  client: ForeignSqliteReaderClient,
  dbPath: string,
  sessionId: string,
  limit: number
): Promise<CodaTranscriptTailResult> {
  return client.codaTranscriptTailLane.read(JSON.stringify([dbPath, sessionId, limit]), (id) => ({
    id,
    kind: 'codaTranscriptTail',
    dbPath,
    sessionId,
    limit
  }))
}

/** Update the sessions.title column Coda's own UI reads, inside the reader worker. */
export function updateCodaSessionTitle(
  client: ForeignSqliteReaderClient,
  dbPath: string,
  sessionId: string,
  title: string
): Promise<number> {
  return client.codaSessionTitleUpdateLane
    .read(JSON.stringify([dbPath, sessionId, title]), (id) => ({
      id,
      kind: 'codaSessionTitleUpdate',
      dbPath,
      sessionId,
      title
    }))
    .then((result) => result.changes)
}
