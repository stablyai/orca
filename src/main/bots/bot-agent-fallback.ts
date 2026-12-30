// Moves a bot's chat to its next fallback agent when its current one hits a usage limit.
import type { Bot, BotLastFallback } from '#shared/bot-types'
import { isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import { remainingBotFallbackEntries } from '#shared/bots/bot-fallback-agents'
import type { SharedFallbackAgentsSettings } from '#shared/bots/fallback/shared-fallback-agents'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  UsageLimitFallbackEntry,
  UsageLimitFallbackFrom,
  UsageLimitProviderFallback
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import type { BotController } from './core/bot-controller'
import type { BotLookAroundStore } from './look-around/bot-look-around-store'

export type BotAgentFallbackDeps = {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'update'>
  /** Look around and Tidy-up chats never move: they run on the agent they were started on. */
  lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  /** The host's settings, for the shared list a bot in `shared` mode follows. */
  getSettings?: () => SharedFallbackAgentsSettings
  now?: () => number
}

type PendingMove = {
  to: UsageLimitFallbackEntry
  from?: UsageLimitFallbackFrom
  clientMessageId: string
}

export function createBotAgentFallback(deps: BotAgentFallbackDeps) {
  const now = deps.now ?? Date.now
  // Keyed to the fallback send itself, so a late commit stays Orca's and no other switch claims it.
  const pending = new Map<string, PendingMove>()
  // The bot's agent when each chat moved: default-follow keeps off it until the owner changes it.
  const moved = new Map<string, { botAgent: string; to: string }>()
  const record = async (
    sessionId: string,
    bot: Bot,
    move: PendingMove,
    previousProvider?: string
  ): Promise<boolean> => {
    const from = move.from?.agent ?? previousProvider
    if (from === undefined || !isBuiltInBotAgent(from) || !isBuiltInBotAgent(move.to.agent)) {
      return false
    }
    const lastFallback: BotLastFallback = {
      from,
      to: move.to.agent,
      at: now(),
      sessionId,
      ...(move.from?.model ? { fromModel: move.from.model } : {}),
      ...(move.from?.effort ? { fromEffort: move.from.effort } : {}),
      ...(move.to.model ? { toModel: move.to.model } : {}),
      ...(move.to.effort ? { toEffort: move.to.effort } : {})
    }
    moved.set(sessionId, { botAgent: bot.agent, to: move.to.agent })
    await deps.bots.update(bot.id, { lastFallback })
    return true
  }
  const fallback: UsageLimitProviderFallback = {
    candidates: (session) => {
      const bot = deps.botOfRecord(session)
      return !bot ||
        bot.paused ||
        deps.lookAround?.botOfLook(session.sessionId) ||
        deps.lookAround?.botOfTidyUp(session.sessionId)
        ? []
        : remainingBotFallbackEntries(
            bot,
            {
              agent: session.provider,
              model: session.options?.model,
              effort: session.options?.effort
            },
            deps.getSettings?.()
          )
    },
    begin: (sessionId, to, clientMessageId, from) => {
      pending.set(sessionId, { to, clientMessageId, ...(from ? { from } : {}) })
    },
    sent: (session, clientMessageId) => {
      const move = pending.get(session.sessionId)
      const bot = deps.botOfRecord(session)
      // A move to another agent is recorded once its harness switch commits, when that agent runs;
      // one to another model of the same agent never switches, so its taken send records it.
      if (
        !move ||
        move.clientMessageId !== clientMessageId ||
        move.from?.agent !== move.to.agent ||
        !bot
      ) {
        return
      }
      pending.delete(session.sessionId)
      void record(session.sessionId, bot, move).catch((error: unknown) => {
        console.warn('[bots] the fallback move could not be recorded', bot.id, error)
      })
    },
    abort: (sessionId) => {
      pending.delete(sessionId)
    }
  }
  return {
    fallback,
    /** Whether a usage limit moved this chat off the bot's unchanged agent onto the one it runs. */
    heldOnFallback(session: AgentSessionRecord, bot: Pick<Bot, 'agent'>): boolean {
      const move = moved.get(session.sessionId)
      return move !== undefined && move.botAgent === bot.agent && move.to === session.provider
    },
    /** The chat just switched agent: whether a usage limit caused it, which is then recorded on the
     *  bot as the agent that ran. The bot's own agent is never changed by it. */
    async switched(
      session: AgentSessionRecord,
      previousProvider: string | undefined,
      clientMessageId?: string
    ): Promise<boolean> {
      const move = pending.get(session.sessionId)
      if (!move || clientMessageId === undefined || move.clientMessageId !== clientMessageId) {
        return false
      }
      pending.delete(session.sessionId)
      const bot = deps.botOfRecord(session)
      if (move.to.agent !== session.provider || !bot || previousProvider === undefined) {
        return false
      }
      return record(session.sessionId, bot, move, previousProvider)
    }
  }
}
