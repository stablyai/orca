// A new bot's first run: its rules ride every turn of its Chat until a turn its owner opened there ends.
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalTurnOpenerRows } from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { BOT_FIRST_RUN_RULES } from './bot-preamble'
import type { BotFirstRun } from './bot-turn-context-types'
import { ownerOpened } from './bot-turn-rows'

type FirstRunBot = Pick<Bot, 'firstRun' | 'chatSessionId' | 'shares'>

export type BotFirstRunWithReply = BotFirstRun & {
  replyEnded?: (botId: string, sessionId: string, turnId: string) => Promise<void> | undefined
}

export function botFirstRun(
  botById: (botId: string) => FirstRunBot | undefined,
  endFirstRun: (botId: string) => Promise<void>
): BotFirstRunWithReply {
  /** Only a new bot's Chat runs first run; its automations and threads run in the same home without. */
  const inFirstRun = (bot: FirstRunBot | undefined, sessionId: string): bot is FirstRunBot =>
    bot?.firstRun === true && bot.chatSessionId === sessionId
  const turnEnded = (
    botId: string,
    sessionId: string,
    journal: AgentJournalTurnOpenerRows,
    turnId: string
  ): Promise<void> | undefined => {
    const bot = botById(botId)
    return inFirstRun(bot, sessionId) && ownerOpened(journal, turnId, bot)
      ? endFirstRun(botId).catch(() => {})
      : undefined
  }
  return {
    rules: (botId, sessionId) =>
      inFirstRun(botById(botId), sessionId) ? BOT_FIRST_RUN_RULES : null,
    turnEnded,
    replyEnded: (botId, sessionId, turnId) => {
      const host = getStructuredAgentSessionHost()
      if (!host || !inFirstRun(botById(botId), sessionId)) {
        return
      }
      // The reply is final even if its workers still hold the general completion.
      return host
        .journalReads(sessionId)
        .then((reads) => readTurnEndedItems(reads, turnId, null))
        .then(async (journal) => {
          if (getStructuredAgentSessionHost() === host) {
            await turnEnded(botId, sessionId, journal, turnId)
          }
        })
        .catch(() => {})
    }
  }
}
