import { writeFile } from 'node:fs/promises'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionContinuationContext } from '#shared/agent-session/agent-session-wire'
import type Database from '../../sqlite/sync-database'
import { journalSqlReads } from '../agent-session-journal/journal-sql-reads'
import type { readJournalSqlPoint } from '../agent-session-journal/journal-sql-point-read'
import { writeContinuationContext } from '../agent-session-wire/recovery/structured-agent-session-continuation-context'

export type ContinuationTranscript = {
  deadline: number
  path: string
  spillPath: string
  stateDirectory: string
  expectedCursor: AgentJournalCursor
}

/** Keep the unbounded export on the reader. Each read releases its WAL snapshot before formatting or streaming. */
export async function stageContinuationTranscript(
  db: Database.Database,
  sessionId: string,
  { deadline, path, spillPath, stateDirectory, expectedCursor }: ContinuationTranscript,
  readPoint: typeof readJournalSqlPoint
): Promise<AgentSessionContinuationContext> {
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()))
  const reads = journalSqlReads(
    {
      point: async (request) =>
        readPoint(
          db,
          request.operation.kind === 'continuation-context'
            ? { sessionId, operation: { ...request.operation, deadline } }
            : request
        )
    },
    sessionId
  )
  const context = await reads.continuationContext()
  if (Date.now() >= deadline) {
    throw new Error('Chat context export timed out')
  }
  if (
    context.cursor.epoch !== expectedCursor.epoch ||
    context.cursor.sequence < expectedCursor.sequence
  ) {
    return { status: 'superseded' }
  }
  return writeContinuationContext({
    context,
    journal: { stateDirectory, reads },
    sessionId,
    wslDistro: null,
    signal,
    spillPath,
    writeSnapshot: async (_state, _session, text) => {
      await writeFile(path, text, { flag: 'wx', mode: 0o600, signal })
      return path
    }
  })
}
