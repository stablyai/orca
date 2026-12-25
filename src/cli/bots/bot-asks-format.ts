// `orca bot asks` as text: one line per ask, newest first.
import type { BotAskRow } from '../../shared/bots/needs-you/bot-ask-row'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

export type BotAsksResult = { bot: string; asks: BotAskRow[] }

export function formatBotAsks(result: BotAsksResult, now = Date.now()): string {
  if (result.asks.length === 0) {
    return 'No asks.'
  }
  return result.asks
    .map((ask) => {
      const when = ago(ask.at, now)
      return [
        ask.state,
        `${BOT_CHAT_ID_PREFIX}${ask.chatId}`,
        ...(when ? [when] : []),
        JSON.stringify(oneLine(ask.question) ?? '')
      ].join('  ')
    })
    .join('\n')
}
