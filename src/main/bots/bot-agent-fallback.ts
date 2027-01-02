// Moves a bot's chat to its next fallback agent when its current one hits a usage limit or stops answering.
import type { Bot, BotLastFallback } from '#shared/bot-types'
import { isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import { BOT_MAX_FALLBACK_HOLD_MOVES } from '#shared/bots/core/bot-record-schemas'
import {
  effectiveBotFallbackEntries,
  remainingBotFallbackEntries
} from '#shared/bots/bot-fallback-agents'
import { botFallbackHoldState, withFallbackHold } from '#shared/bots/fallback/bot-fallback-holds'
import { botAutomationSetup, botOnSetup } from '#shared/bots/settings/bot-agent-setup'
import { fallbackOrderIndex } from '#shared/bots/fallback/fallback-agent-entries'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { SharedFallbackAgentsSettings } from '#shared/bots/fallback/shared-fallback-agents'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  UsageLimitFallbackEntry,
  UsageLimitFallbackFrom,
  UsageLimitProviderFallback
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import type { BotController } from './core/bot-controller'
import type { BotLookAroundStore } from './look-around/bot-look-around-store'
import { botEffectiveLaunchOptions } from './chats/bot-start-options'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

export type BotAgentFallbackDeps = {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'update'>
  /** Look around and Tidy-up chats never move: they run on the agent they were started on. */
  lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  /** A chat started as a worker follows the worker list, never its bot's. */
  isWorker?: (sessionId: string) => boolean
  /** The bot target of the automation whose run started the chat, if one did; 'deleted' when that
   *  automation is gone, so its pin and opt-in are unknown. */
  automationTargetOf?: (sessionId: string) => AutomationBotTarget | 'deleted' | undefined
  /** The host's settings, for the shared list a bot in `shared` mode follows. */
  getSettings?: () => SharedFallbackAgentsSettings & Parameters<typeof botEffectiveLaunchOptions>[0]
  now?: () => number
}

type PendingMove = {
  to: UsageLimitFallbackEntry
  from?: UsageLimitFallbackFrom
  clientMessageId: string
  turnItemId?: string
}

/** The chat's saved move, also one its owner released since: a run still follows it. */
const savedHold = (bot: Pick<Bot, 'fallbackHolds'>, sessionId: string) =>
  bot.fallbackHolds?.find((hold) => hold.sessionId === sessionId)

export function createBotAgentFallback(deps: BotAgentFallbackDeps) {
  const now = deps.now ?? Date.now
  // Keyed to the fallback send itself, so a late commit stays Orca's and no other switch claims it.
  const pending = new Map<string, PendingMove>()
  const record = async (
    sessionId: string,
    bot: Bot,
    move: PendingMove,
    previousProvider?: string
  ): Promise<boolean> => {
    const from = move.from?.agent ?? previousProvider
    const to = move.to.agent
    if (from === undefined || !isBuiltInBotAgent(to)) {
      return false
    }
    // A custom primary's move is Orca's too, but `lastFallback` can name only built-in agents.
    const lastFallback: BotLastFallback | undefined = isBuiltInBotAgent(from)
      ? {
          from,
          to,
          at: now(),
          sessionId,
          ...(move.from?.model ? { fromModel: move.from.model } : {}),
          ...(move.from?.effort ? { fromEffort: move.from.effort } : {}),
          ...(move.to.model ? { toModel: move.to.model } : {}),
          ...(move.to.effort ? { toEffort: move.to.effort } : {})
        }
      : undefined
    // Saved on the bot, so default-follow leaves the chat where it moved after a restart too.
    await deps.bots.update(bot.id, (current) => {
      const moves = [
        ...(savedHold(current, sessionId)?.moves ?? []).filter(
          (kept) => kept.turnItemId !== move.turnItemId
        ),
        ...(move.turnItemId
          ? [{ turnItemId: move.turnItemId, clientMessageId: move.clientMessageId }]
          : [])
      ].slice(-BOT_MAX_FALLBACK_HOLD_MOVES)
      return {
        ...(lastFallback ? { lastFallback } : {}),
        fallbackHolds: withFallbackHold(current.fallbackHolds, {
          sessionId,
          botAgent: bot.agent,
          to,
          ...(moves.length ? { moves } : {})
        })
      }
    })
    return true
  }
  /** Whether the chat still runs what the bot starts on by default, whose model the host wrote out:
   *  it sits on the primary agent even where a later entry names that same model. */
  const onPrimaryDefault = (bot: Bot, session: AgentSessionRecord): boolean => {
    const settings = deps.getSettings?.()
    return (
      settings !== undefined &&
      session.provider === bot.agent &&
      bot.launch?.model === undefined &&
      session.options?.model !== undefined &&
      session.options.model === botEffectiveLaunchOptions(settings, bot).model &&
      botFallbackHoldState(bot, session.sessionId, session.provider) === undefined
    )
  }
  /** The bot a chat's fallback order starts from: a run on an agent its automation pins starts from
   *  that agent, and moves only when the automation opts in, since a person picked that agent. */
  const followed = (bot: Bot, session: AgentSessionRecord): Bot | null => {
    const target = deps.automationTargetOf?.(session.sessionId)
    if (target === 'deleted') {
      // Only a run on the bot's own agent is surely unpinned; any other may lack the opt-in.
      return session.provider === bot.agent ? bot : null
    }
    const setup = target?.botId === bot.id ? botAutomationSetup(target, bot) : null
    if (!setup?.own) {
      return bot
    }
    if (target?.useBotFallback !== true) {
      return null
    }
    // A pinned agent already in the bot's order moves on from where it sits there, never back.
    const order = [
      { agent: bot.agent, ...(bot.launch?.model ? { model: bot.launch.model } : {}) },
      ...effectiveBotFallbackEntries(bot, deps.getSettings?.())
    ]
    const pinned = { agent: setup.agent, model: setup.launch?.model }
    return fallbackOrderIndex(order, pinned) === -1 ? botOnSetup(bot, setup) : bot
  }
  const fallback: UsageLimitProviderFallback = {
    candidates: (session) => {
      const owner = deps.botOfRecord(session)
      const bot = owner && followed(owner, session)
      return !bot ||
        bot.paused ||
        deps.isWorker?.(session.sessionId) ||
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
            deps.getSettings?.(),
            onPrimaryDefault(bot, session)
          )
    },
    begin: (sessionId, to, clientMessageId, from, turnItemId) => {
      pending.set(sessionId, {
        to,
        clientMessageId,
        ...(from ? { from } : {}),
        ...(turnItemId ? { turnItemId } : {})
      })
    },
    movedOn: (session, turnItemId) => {
      const bot = deps.botOfRecord(session)
      const moves = bot && savedHold(bot, session.sessionId)?.moves
      return moves?.find((saved) => saved.turnItemId === turnItemId)?.clientMessageId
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

/** A bot chat's turn failed, or its send was refused before any turn: when its agent could not start,
 *  ended mid-turn or lost its provider, the chat moves on as a usage limit moves it. Any other failure,
 *  or a chat with no list, stays put. */
export function moveBotChatOffUnresponsiveAgent(
  failure: Pick<
    StructuredAgentSessionRequestFailure,
    'sessionId' | 'kind' | 'clientMessageId' | 'death' | 'id'
  >,
  host: Pick<StructuredAgentSessionHost, 'usageLimitContinue' | 'serialize'> | null
): void {
  // A refused send is read by its message id; `id` is already its journal item key.
  const refusedSend = failure.kind === 'refused-send' ? failure.clientMessageId : undefined
  if (!host || (failure.kind === 'refused-send' && !refusedSend)) {
    return
  }
  // A crash is reported before its exit cleanup saves the interrupted turn the cut reads.
  const done =
    failure.kind === 'turn'
      ? host.usageLimitContinue.fallback.beginTurnMove(failure.sessionId, failure.id)
      : undefined
  const exitSaved = failure.death
    ? host.serialize(failure.sessionId, async () => {})
    : Promise.resolve()
  void exitSaved
    .then(() =>
      host.usageLimitContinue.fallback.moveUnresponsive(
        failure.sessionId,
        refusedSend ? { refusedSend } : undefined
      )
    )
    .catch((error: unknown) => {
      console.warn('[bots] could not move a chat to its fallback agent', error)
    })
    .finally(done)
}
