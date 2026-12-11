import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalDomainImportHeader } from '../journal-domain-import'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalWriterCommit } from '../journal-writer-changes'

export function createEmptyJournalImportHeader(
  identity: AgentSessionJournalIdentity
): JournalDomainImportHeader {
  return {
    sessionId: identity.sessionId,
    workspaceId: identity.workspaceId,
    epoch: randomUUID(),
    head: {
      lastSequence: 0,
      highestFence: 0,
      contextBoundary: 0,
      lastActivityAt: 0,
      derivedTurnItemId: null,
      historyOrigin: null,
      queueFailureBoundary: 0,
      queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
    }
  }
}

export async function readPendingOpenHeadCommit(
  readers: JournalSqlReaderPool,
  sessionId: string
): Promise<JournalWriterCommit> {
  const head = await readers.point({ sessionId, operation: { kind: 'metadata' } })
  if (head.kind !== 'metadata') {
    throw new Error('journal reader returned no opening head')
  }
  const { cursor, queueRevision, queueWaitingCount, physicalCursor: value } = head
  return {
    cursor,
    queueRevision,
    queueWaitingCount,
    value,
    inputChanged: false,
    items: [],
    keys: [],
    inputKeys: [],
    effects: []
  }
}
