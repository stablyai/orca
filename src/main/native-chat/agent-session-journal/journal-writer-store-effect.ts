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

export function applyJournalWriterStoreEffect(
  db: Database.Database,
  effect: Extract<JournalWriterEffect, { kind: 'store' }>,
  rows: readonly (JournalRow | JournalWriterCoordinate)[] = []
): JournalWriterStoreResult {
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
  const input = effect.mutation.input
  if (input.kind === 'command' && input.command.kind === 'tab-visibility') {
    if (input.command.onlyIfUnsent) {
      if (!input.command.writerFence || input.command.onlyIfUnsent.expires <= Date.now()) {
        throw new Error('thread_switch_expired')
      }
      // 每个 epoch 都查，包含冷会话、尚未启动的队列和已接收记录。
      const check =
        db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM journal_items WHERE session_id=?)
       OR EXISTS(SELECT 1 FROM journal_queue_cards WHERE session_id=?)
       OR EXISTS(SELECT 1 FROM journal_submission_attempts WHERE session_id=?)
       OR EXISTS(SELECT 1 FROM journal_send_receipts WHERE session_id=?)`)
      for (const id of [input.command.sessionId, input.command.onlyIfUnsent.targetId]) {
        if (check.get(id, id, id, id)) {
          throw new Error('thread_has_input')
        }
      }
    }
    commitAgentSessionPublicationFence(input.command.writerFence)
  }
  writeAgentSessionStoreRows(db, resolved.writes)
  if (
    input.kind === 'command' &&
    input.command.kind === 'rekey-workspace-locations' &&
    Array.isArray(resolved.value) &&
    resolved.value.length > 0
  ) {
    const rekeyChatState = db.prepare(
      'UPDATE journal_chat_state SET workspace_id = ? WHERE session_id = ? AND workspace_id = ?'
    )
    for (const applied of resolved.value) {
      if (
        applied &&
        typeof applied === 'object' &&
        'sessionId' in applied &&
        'fromWorkspaceId' in applied &&
        'toWorkspaceId' in applied &&
        typeof applied.sessionId === 'string' &&
        typeof applied.fromWorkspaceId === 'string' &&
        typeof applied.toWorkspaceId === 'string'
      ) {
        rekeyChatState.run(applied.toWorkspaceId, applied.sessionId, applied.fromWorkspaceId)
      }
    }
  }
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
    value: resolved.value
  }
}
