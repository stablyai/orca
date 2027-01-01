// Whether a message that waits in a bot's chat may still run, asked right before it does: that covers a
// chat that wasn't open when its author lost it, a worker's, a restart and a failed cut.
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import { QueuedMessageNotOwedError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botOfSession } from '../chats/bot-session-tabs'
import { botShareSeesChat } from './bot-share-chats'

/** Whether a teammate who wrote it may no longer be in the chat. Nobody loses it while their team only
 *  waits to be read again. */
export function authorLostChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  typedBy: AgentJournalTypedBy | undefined
): boolean {
  const { records } = runtime.parts.bots
  // The owner's own devices never carry the teammate's mark.
  const accountId = typedBy?.by === 'device' && typedBy.share ? typedBy.accountId : undefined
  const bot = accountId ? botOfSession(records, sessionId) : null
  if (!accountId || !bot) {
    return false
  }
  const person = { botId: bot.id, accountId }
  const { shareRoles } = records
  return (
    shareRoles.accessOf(person) === 'none' ||
    (shareRoles.readable() &&
      shareRoles.roleOf(person) === 'member' &&
      !botShareSeesChat(runtime, { kind: 'bot-share', ...person, member: true }, sessionId))
  )
}

/** Stale, so whoever hands it over takes it back instead. */
export function assertAuthorStillInChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string,
  typedBy: AgentJournalTypedBy | undefined
): void {
  if (authorLostChat(runtime, sessionId, typedBy)) {
    throw new QueuedMessageNotOwedError(messageId, 'stale')
  }
}
