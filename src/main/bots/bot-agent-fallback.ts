// Moves a bot's chat to its next fallback agent when its current one hits a usage limit.
import type { Bot } from '../../shared/bot-types'
import { isBotAgent } from '../../shared/bot-types'
import { remainingBotFallbackEntries } from '../../shared/bots/bot-fallback-agents'
import type { SharedFallbackAgentsSettings } from '../../shared/settings/shared-fallback-agents'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { UsageLimitProviderFallback } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import type { BotController } from './bot-controller'
import type { BotLookAroundStore } from './bot-look-around-store'

export type BotAgentFallbackDeps = {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'update'>
  /** Look around and Tidy-up chats never move: they run on the agent they were started on. */
  lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  /** The host's settings, for the shared list a bot in `shared` mode follows. */
  getSettings?: () => SharedFallbackAgentsSettings
  now?: () => number
}

export function createBotAgentFallback(deps: BotAgentFallbackDeps) {
  const now = deps.now ?? Date.now
  // Keyed to the fallback send itself, so a late commit stays Orca's and no other switch claims it.
  const pending = new Map<string, { to: string; clientMessageId: string }>()
  const fallback: UsageLimitProviderFallback = {
    candidates: (record) => {
      const bot = deps.botOfRecord(record)
      return !bot ||
        bot.paused ||
        deps.lookAround?.botOfLook(record.sessionId) ||
        deps.lookAround?.botOfTidyUp(record.sessionId)
        ? []
        : remainingBotFallbackEntries(
            bot,
            { agent: record.provider, model: record.options?.model },
            deps.getSettings?.()
          )
    },
    begin: (sessionId, to, clientMessageId) => {
      pending.set(sessionId, { to: to.agent, clientMessageId })
    },
    abort: (sessionId) => {
      pending.delete(sessionId)
    }
  }
  return {
    fallback,
    /** The chat just switched agent: whether a usage limit caused it, which is then recorded on the
     *  bot as the agent that ran. The bot's own agent is never changed by it. */
    async switched(
      record: AgentSessionRecord,
      previousProvider: string | undefined,
      clientMessageId?: string
    ): Promise<boolean> {
      const mark = pending.get(record.sessionId)
      if (!mark || clientMessageId === undefined || mark.clientMessageId !== clientMessageId) {
        return false
      }
      pending.delete(record.sessionId)
      const bot = deps.botOfRecord(record)
      if (
        mark.to !== record.provider ||
        !bot ||
        previousProvider === undefined ||
        !isBotAgent(previousProvider) ||
        !isBotAgent(record.provider)
      ) {
        return false
      }
      const lastFallback = {
        from: previousProvider,
        to: record.provider,
        at: now(),
        sessionId: record.sessionId
      }
      await deps.bots.update(bot.id, { lastFallback })
      return true
    }
  }
}
