// A bot taking back its open question on an item. When another of its chats withdraws it, the write
// records whether the item's chat was confirmed closed (unknown is not closed): only then does the
// mail that falls back to the withdrawing chat stay a note there. A chat that closes after the write,
// or one Orca could not read, leaves the work it held to the chat its mail falls back to, which that
// mail wakes.
import type { BotItemWriteOutcome } from '../../../bots/bot-items-input'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { BotItemWriter } from './bots-items-caller'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionMailReach } from '../../orchestration/mailbox/routing/structured-session-mail-address'

/** Whether the named chat is confirmed closed: every record of its /clear lineage reads back on its
 *  own, and the chat it runs now had its tab closed. Anything less is unknown, never closed: no host
 *  or records store yet, a read that fails, a record not loaded, or one flagged unreadable at the
 *  root, between or at the tip (its salvaged view proves nothing), a store that can't say which are
 *  unreadable, or a chat that takes no mail for another reason (another host, a background run). */
export async function botChatKnownClosedToMail(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost' | 'getOrchestrationDb'>,
  id: string
): Promise<boolean> {
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  try {
    const store = readAgentSessionRecordStore()
    if (!store || !isOrcaSessionId(id)) {
      return false
    }
    let root: AgentSessionConversationView | null = null
    const seen = new Set<string>()
    for (let hop: string | null = id; hop !== null;) {
      if (seen.has(hop) || store.isSessionUnreadable?.(hop) !== false) {
        return false
      }
      seen.add(hop)
      const record = store.getRecord(hop)
      if (!record) {
        return false
      }
      root ??= record
      hop = clearedInto(record)
    }
    if (!root) {
      return false
    }
    const reach = structuredSessionMailReach(store, root, runtime.getOrchestrationDb())
    return reach.kind === 'ended' && reach.reason === 'closed'
  } catch {
    return false
  }
}

export async function withdrawItemAsk(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost' | 'getOrchestrationDb'>,
  store: Pick<BotItemsRemote, 'withdrawAsk'>,
  item: BotItemRecord,
  ask: number,
  reason: string,
  writer: Pick<BotItemWriter, 'bot' | 'actor'>
): Promise<BotItemWriteOutcome> {
  const itemChatClosed =
    writer.actor.chatId !== item.chatId &&
    writer.bot.id === item.ownerBotId &&
    (await botChatKnownClosedToMail(runtime, item.chatId))
  // Names the chat it checked, so the store ignores the check if the item has moved since.
  const closedChatId = itemChatClosed ? item.chatId : null
  return store.withdrawAsk(item.uid, ask, reason, writer.actor, Date.now(), closedChatId)
}
