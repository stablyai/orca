// A batch of a bot's chats moved one by one, each decided again where it is written, and the plan
// a restore makes from a receipt.
import type { Bot } from '../../shared/bot-types'
import {
  sameBotModelValues,
  type BotModelChat,
  type BotModelChatResult,
  type BotModelReceipt,
  type BotModelValues
} from '../../shared/bots/bot-model-change'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredCallerFor } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import type { RpcContext } from '../runtime/rpc/core'
import { botModelChatRefusal } from './bot-model-chats'
import { plannedBotModelChatWrite, writeBotModelChat } from './bot-model-chat-write'

function chatResult(
  chat: BotModelChat,
  outcome: BotModelChatResult['outcome'],
  current: BotModelValues = chat.current,
  reason?: string
): BotModelChatResult {
  return {
    sessionId: chat.sessionId,
    id: chat.id,
    title: chat.title,
    home: chat.home,
    provider: chat.provider,
    previous: chat.current,
    current,
    outcome,
    ...(reason ? { reason } : {})
  }
}

export type PlannedChat = {
  chat: BotModelChat
  /** The values to write, from what the chat holds when its write comes; absent: left alone. */
  target?: (now: BotModelValues) => BotModelValues
  /** A restore writes only while the chat still holds these, checked again where it writes. */
  expected?: BotModelValues
  outcome?: BotModelChatResult['outcome']
  reason?: string
}

/** Hears of each chat's write before it is made and once it settles, so a receipt can hold it ahead. */
type ChatWriteJournal = {
  intend: (sessionId: string, previous: BotModelValues, applied: BotModelValues) => void
  /** `result` changed the record (a partial write included), or null when nothing landed. */
  settle: (sessionId: string, result: BotModelChatResult | null) => void
}

/** Writes each chat's target, or with `dryRun` only says what it would; chats left alone say why. */
export async function writeBotModelChats(
  context: RpcContext,
  bot: Bot,
  planned: readonly PlannedChat[],
  dryRun: boolean,
  journal?: ChatWriteJournal
): Promise<BotModelChatResult[]> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  const { runtime } = context
  const caller = structuredCallerFor(context)
  const results: BotModelChatResult[] = []
  for (const { chat, target: targetOf, expected, outcome, reason } of planned) {
    const target = targetOf?.(chat.current)
    if (!targetOf || !target) {
      results.push(chatResult(chat, outcome ?? 'refused', chat.current, reason))
    } else if (sameBotModelValues(chat.current, target)) {
      results.push(chatResult(chat, 'unchanged'))
    } else if (dryRun) {
      const would = plannedBotModelChatWrite(host, chat.sessionId, chat.current, target, !!expected)
      results.push(chatResult(chat, would, would === 'planned' ? target : chat.current))
    } else if (!host || !store) {
      results.push(chatResult(chat, 'refused', chat.current, 'Chats are unavailable on this host.'))
    } else {
      // Asked again in the chat's lane: one that became a worker or left the bot meanwhile stays.
      const refusal = () =>
        botModelChatRefusal(
          store,
          runtime.getOrchestrationDb(),
          bot,
          runtime.lookAround,
          chat.sessionId
        )
      // One chat's failure leaves the rest to move; its row says why.
      const written = await writeBotModelChat(host, caller, chat.sessionId, targetOf, {
        refusal,
        ...(expected ? { expected } : {}),
        ...(journal
          ? { intend: (previous, applied) => journal.intend(chat.sessionId, previous, applied) }
          : {})
      }).catch((error: unknown) => ({
        outcome: 'refused' as const,
        previous: chat.current,
        current: chat.current,
        reason: error instanceof Error ? error.message : String(error)
      }))
      const result: BotModelChatResult = {
        ...chatResult(
          chat,
          written.outcome,
          written.current,
          'reason' in written ? written.reason : undefined
        ),
        // What the record held right before this write, so a restore puts back exactly that.
        previous: written.previous
      }
      results.push(result)
      journal?.settle(
        chat.sessionId,
        sameBotModelValues(result.previous, result.current) ? null : result
      )
    }
  }
  return results
}

export function skippedBotModelChat(chat: BotModelChat): PlannedChat | null {
  return chat.skip ? { chat, outcome: `skipped-${chat.skip}` } : null
}

/** Each receipt chat's restore, by the host's own reading of the bot's chats: only a value still as
 *  the set left it goes back (a later pick is the newer choice), and only to a chat still the bot's. */
export function planRestoredChats(
  receipt: Pick<BotModelReceipt, 'chats'>,
  chats: ReadonlyMap<string, BotModelChat>
): PlannedChat[] {
  return receipt.chats.map(({ sessionId, previous, applied, confirmed }): PlannedChat => {
    const chat = chats.get(sessionId)
    if (chat && !confirmed) {
      // Its set was cut off around this write: with no proof it landed, nothing here undoes it.
      return {
        chat,
        outcome: 'refused',
        reason: 'Its set stopped before this change was known to land, so it is left as it is.'
      }
    }
    if (!chat) {
      const gone = { sessionId, id: sessionId, title: null, home: false, closed: true }
      return {
        chat: { ...gone, provider: '', current: applied },
        outcome: 'refused',
        reason: 'It is no longer one of this bot’s chats on this host.'
      }
    }
    return (
      skippedBotModelChat(chat) ??
      (sameBotModelValues(chat.current, applied)
        ? { chat, target: () => previous, expected: applied }
        : { chat, outcome: 'skipped-changed' })
    )
  })
}
