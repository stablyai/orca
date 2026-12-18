// The Runs in menu's values: new, chat (the bot's Chat), or chat:<id> for one of its other chats, as
// `--runs-in` takes them.
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '../../../../../shared/bots/bot-chat-row'
import { botMentionOffersChat } from '../../../../../shared/bots/bot-mention-context'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'

type RunsIn = Pick<AutomationBotTarget, 'runsIn' | 'chat'>

export function botRunsInChoice(target: RunsIn): string {
  return target.chat ? `${BOT_CHAT_ID_PREFIX}${target.chat.sessionId}` : target.runsIn
}

/** The bot's chats a run can be pointed at: open ones that take mail, not its Home Chats (that is "chat"). */
export function botRunsInChats(rows: readonly BotChatRow[]): BotChatRow[] {
  return rows.filter((row) => !row.home && botMentionOffersChat(row))
}

/** The target once Runs in is `choice`. A run in a chat stays on that chat's agent, so its own agent
 *  goes; going back to the chosen or saved chat keeps what the host set on it (homeIfGone). */
export function withBotRunsInChoice(
  target: AutomationBotTarget,
  choice: string,
  rows: readonly BotChatRow[],
  savedChat?: AutomationBotTarget['chat']
): AutomationBotTarget {
  const { agentSetup, chat: chosen, ...rest } = target
  if (choice === 'new') {
    return { ...rest, runsIn: 'new', ...(agentSetup ? { agentSetup } : {}) }
  }
  if (choice === 'chat') {
    return { ...rest, runsIn: 'chat' }
  }
  const sessionId = choice.startsWith(BOT_CHAT_ID_PREFIX)
    ? choice.slice(BOT_CHAT_ID_PREFIX.length)
    : ''
  if (!sessionId) {
    return target
  }
  const kept = [chosen, savedChat].find((chat) => chat?.sessionId === sessionId)
  if (kept) {
    return { ...rest, runsIn: 'chat', chat: kept }
  }
  const title = rows.find((row) => row.id === sessionId)?.title
  return { ...rest, runsIn: 'chat', chat: { sessionId, ...(title ? { title } : {}) } }
}

/** Whether the saved chat still takes runs: 'unknown' before the chats are read, and for a group
 *  room seat, which the bot's chat list never shows. */
export type SavedBotChatState = 'open' | 'closed' | 'gone' | 'unknown'

export function savedBotChatState(
  chat: NonNullable<AutomationBotTarget['chat']>,
  rows: readonly BotChatRow[] | null
): SavedBotChatState {
  // A host whose chat store can't open answers with no chats at all, which proves no deletion.
  if (!rows || rows.length === 0 || isBotGroupMemberSession(chat.sessionId)) {
    return 'unknown'
  }
  const row = rows.find((entry) => entry.id === chat.sessionId)
  if (!row) {
    return 'gone'
  }
  if (!row.closed) {
    return 'open'
  }
  // Only an ended chat is known closed; one run elsewhere or not checkable may take the next run.
  return row.reason === 'ended' ? 'closed' : 'unknown'
}
