// Moves a bot's chat to its next fallback agent when its current one hits a usage limit.
import type { Bot } from '../../shared/bot-types'
import { isBotAgent } from '../../shared/bot-types'
import { remainingBotFallbackAgents } from '../../shared/bots/bot-fallback-agents'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { UsageLimitProviderFallback } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import type { BotController } from './bot-controller'
import type { BotLookAroundStore } from './bot-look-around-store'

/** A switch Orca asked for waits this long to land; after it, a switch is the person's again. */
const PENDING_SWITCH_MS = 10 * 60_000

export type BotAgentFallbackDeps = {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'update'>
  /** Look around and Tidy-up chats never move: they run on the agent they were started on. */
  lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  now?: () => number
}

export function createBotAgentFallback(deps: BotAgentFallbackDeps) {
  const now = deps.now ?? Date.now
  const pending = new Map<string, { to: string; at: number }>()
  const fallback: UsageLimitProviderFallback = {
    candidates: (record) => {
      const bot = deps.botOfRecord(record)
      return !bot ||
        bot.paused ||
        deps.lookAround?.botOfLook(record.sessionId) ||
        deps.lookAround?.botOfTidyUp(record.sessionId)
        ? []
        : remainingBotFallbackAgents(bot, record.provider)
    },
    begin: (sessionId, to) => {
      pending.set(sessionId, { to, at: now() })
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
      previousProvider: string | undefined
    ): Promise<boolean> {
      const mark = pending.get(record.sessionId)
      if (!mark) {
        return false
      }
      pending.delete(record.sessionId)
      const bot = deps.botOfRecord(record)
      if (
        mark.to !== record.provider ||
        now() - mark.at > PENDING_SWITCH_MS ||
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
