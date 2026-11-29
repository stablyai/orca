import { writeDeletedChat } from './journal-deleted-chats'
import type Database from '../../sqlite/sync-database'
import { writeAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import type {
  JournalWriterEffect,
  JournalWriterStoreResult,
  JournalWriterCoordinate
} from './journal-writer-effects'
import type { JournalRow } from './durable-rows/journal-row-schema'
import { resolveJournalWriterStoreMutation } from './journal-writer-store-mutation'
import { commitAgentSessionPublicationFence } from '../../runtime/agent-session/agent-session-publication-fence'
import { markJournalChatForgotten } from './journal-forgotten-chats'
import { absorbForgottenJournalLegacyChat } from './database/journal-legacy-compare'
import { forgetJournalConnectorReplies } from './connector-replies/journal-connector-replies'
import { assertJournalSqlOpenMember } from './journal-sql-open-members'

export function applyJournalWriterStoreEffect(
  db: Database.Database,
  effect: Extract<JournalWriterEffect, { kind: 'store' }>,
  rows: readonly (JournalRow | JournalWriterCoordinate)[] = []
): JournalWriterStoreResult {
  const input = effect.mutation.input
  if (input.kind === 'command' && input.command.kind === 'reserve' && input.command.member !== undefined) {
    assertJournalSqlOpenMember(db, input.command.request.sessionId, input.command.member)
  } else if (input.kind === 'record' && input.command.kind === 'prove' && input.command.member !== undefined) {
    assertJournalSqlOpenMember(db, input.sessionId, input.command.member)
  } else if (input.kind === 'operation' && input.openMember) {
    assertJournalSqlOpenMember(db, input.openMember.id, input.openMember.member)
  }
  const resolved = resolveJournalWriterStoreMutation(
    db,
    effect.mutation.input,
    effect.mutation.at,
    rows
      .flatMap((row) =>
        'planApprovalMode' in row && row.planApprovalMode ? [row.planApprovalMode] : []
      )
      .at(-1),
    effect.mutation.runtime
  )
  if (input.kind === 'command' && input.command.kind === 'tab-visibility') {
    commitAgentSessionPublicationFence(input.command.writerFence)
  }
  writeAgentSessionStoreRows(db, resolved.writes)
  const forgotten =
    input.kind === 'command' && resolved.value === true
      ? input.command.kind === 'forget-idle'
        ? [input.command.sessionId]
        : input.command.kind === 'forget-chat'
          ? input.command.sessionIds
          : []
      : []
  for (const sessionId of forgotten) {
    markJournalChatForgotten(db, sessionId)
    absorbForgottenJournalLegacyChat(db, sessionId)
    // Its connector requests are owed an outcome still: the chat no longer has them.
    forgetJournalConnectorReplies(db, sessionId, Date.now())
  }
  if (input.kind === 'command' && input.command.kind === 'forget-chat' && resolved.value === true) {
    // In the deletion's own transaction: nothing can see the records gone without the tombstone.
    const { chatId, sessionIds, conversations } = input.command
    writeDeletedChat(db, { chatId, sessionIds: [...sessionIds], conversations: [...conversations] })
  }
  return {
    kind: 'store',
    disposition: resolved.changed ? 'applied' : 'noop',
    writes: resolved.acknowledged,
    membership: resolved.membership,
    value: resolved.value
  }
}
