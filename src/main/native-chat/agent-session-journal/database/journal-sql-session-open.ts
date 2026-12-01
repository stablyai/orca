import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalSqlConversions } from '../journal-sql-conversions'
import type { JournalOpenRecovery } from '../journal-writer-command'
import { assertJournalChatReadable } from '../replay/journal-open-failure'

/** Opens or founds a chat session's physical epoch inside its serialized session lane. */
export async function openJournalSqlSession(
  deps: {
    readonly readOnly: boolean
    readonly writer: JournalSqlOwner
    readonly readers: JournalSqlReaderPool
    readonly conversions: JournalSqlConversions
  },
  identity: AgentSessionJournalIdentity,
  savedAt: number,
  recover?: JournalOpenRecovery
) {
  assertJournalChatReadable(deps.readOnly)
  let epoch = await deps.conversions.ensure(identity.sessionId)
  if (epoch === null) {
    const founded = await deps.writer.maintain({
      kind: 'import-finish',
      header: {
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
    })
    if (typeof founded !== 'string') {
      throw new Error('founded journal has no physical epoch')
    }
    epoch = founded
    deps.conversions.rememberReady(identity.sessionId, epoch)
  }
  const target = { sessionId: identity.sessionId, epoch, ownerToken: randomUUID() }
  try {
    return {
      target,
      commit: await deps.writer.write({ target, operation: { kind: 'open', recover }, savedAt })
    }
  } catch (error) {
    if (!deps.writer.recordsPending) {
      throw error
    }
  }
  const head = await deps.readers.point({
    sessionId: identity.sessionId,
    operation: { kind: 'metadata' }
  })
  if (head.kind !== 'metadata') {
    throw new Error('journal reader returned no opening head')
  }
  const { cursor, queueRevision, queueWaitingCount, physicalCursor: value } = head
  const empty = { inputChanged: false, items: [], keys: [], inputKeys: [], effects: [] }
  return { target, commit: { cursor, queueRevision, queueWaitingCount, value, ...empty } }
}
