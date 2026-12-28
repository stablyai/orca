// `orca bot asks` as text: one line per ask, newest first.
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

type BotAsksResult = RpcResultByMethod['bots.asks']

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
