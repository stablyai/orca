import {
  parseCodaTranscriptFullResult,
  parseCodaTranscriptTailResult,
  parseCodaTitleUpdateResult,
  codaTranscriptFullFailure,
  codaTranscriptTailFailure,
  codaTitleUpdateFailure,
  type CodaTranscriptFullResult,
  type CodaTranscriptTailResult,
  type CodaTitleUpdateResult
} from './coda-transcript-result'
import { ForeignSqliteReaderLane } from './foreign-sqlite-reader-lane'

// Coda lanes composed into the shared reader client without growing it past max-lines.

export class ForeignSqliteReaderCodaLanes {
  private readonly codaTranscriptFull: ForeignSqliteReaderLane<CodaTranscriptFullResult>
  private readonly codaTranscriptTail: ForeignSqliteReaderLane<CodaTranscriptTailResult>
  private readonly codaSessionTitleUpdate: ForeignSqliteReaderLane<CodaTitleUpdateResult>
  private nextTitleWriteSeq = 0

  constructor(options: Parameters<typeof ForeignSqliteReaderLane.settingsFactory>[0]) {
    const settings = ForeignSqliteReaderLane.settingsFactory(options)
    this.codaTranscriptFull = new ForeignSqliteReaderLane(
      'codaTranscriptFull',
      parseCodaTranscriptFullResult,
      codaTranscriptFullFailure,
      settings('codaTranscriptFull')
    )
    this.codaTranscriptTail = new ForeignSqliteReaderLane(
      'codaTranscriptTail',
      parseCodaTranscriptTailResult,
      codaTranscriptTailFailure,
      settings('codaTranscriptTail')
    )
    this.codaSessionTitleUpdate = new ForeignSqliteReaderLane(
      'codaSessionTitleUpdate',
      parseCodaTitleUpdateResult,
      codaTitleUpdateFailure,
      settings('codaSessionTitleUpdate')
    )
  }

  readCodaTranscriptFull(dbPath: string, sessionId: string): Promise<CodaTranscriptFullResult> {
    return this.codaTranscriptFull.read(JSON.stringify([dbPath, sessionId]), (id) => ({
      id,
      kind: 'codaTranscriptFull',
      dbPath,
      sessionId
    }))
  }

  readCodaTranscriptTail(
    dbPath: string,
    sessionId: string,
    limit: number,
    beforeOffset?: number
  ): Promise<CodaTranscriptTailResult> {
    return this.codaTranscriptTail.read(
      JSON.stringify([dbPath, sessionId, limit, beforeOffset ?? null]),
      (id) => ({
        id,
        kind: 'codaTranscriptTail',
        dbPath,
        sessionId,
        limit,
        ...(beforeOffset !== undefined ? { beforeOffset } : {})
      })
    )
  }

  readCodaSessionTitleUpdate(
    dbPath: string,
    sessionId: string,
    title: string
  ): Promise<number | null> {
    // A title write is not a read: identical arguments must still hit coda.db, so the
    // dedupe key carries a per-call nonce instead of sharing one pending write.
    return this.codaSessionTitleUpdate
      .readWithStatus(
        JSON.stringify([dbPath, sessionId, title, this.nextTitleWriteSeq++]),
        (id) => ({
          id,
          kind: 'codaSessionTitleUpdate',
          dbPath,
          sessionId,
          title
        })
      )
      .then((result) => (result.ok ? result.value.changes : null))
  }

  dispose(): void {
    this.codaTranscriptFull.dispose()
    this.codaTranscriptTail.dispose()
    this.codaSessionTitleUpdate.dispose()
  }
}
