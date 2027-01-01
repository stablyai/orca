// Moves a bot's chat to its next fallback agent when its current one hits a usage limit or stops answering.
import type { Bot, BotLastFallback } from '#shared/bot-types'
import { isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import {
  BOT_MAX_FALLBACK_HOLD_MOVES,
  type BotFallbackHold
} from '#shared/bots/core/bot-record-schemas'
import {
  effectiveBotFallbackEntries,
  remainingBotFallbackEntries,
  type BotFallbackEntry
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
import type { UsageLimitFallbackOutcome } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-move-of'
import type { StructuredAgentSessionRequestFailure } from '../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

export type BotAgentFallbackDeps = {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'update' | 'agentChanges'>
  /** Look around and Tidy-up chats never move: they run on the agent they were started on. */
  lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
  /** A chat started as a worker follows the worker list, never its bot's. */
  isWorker?: (sessionId: string) => boolean
  /** The bot target of the automation whose run started the chat, if one did; 'deleted' when that
   *  automation is gone, so its pin and opt-in are unknown. */
  automationTargetOf?: (sessionId: string) => AutomationBotTarget | 'deleted' | undefined
  /** The host's settings, for the shared list a bot in `shared` mode follows. */
  getSettings?: () => SharedFallbackAgentsSettings & Parameters<typeof botEffectiveLaunchOptions>[0]
  /** Whether a chat was deleted for good, so its hold can go; absent, none counts as deleted. */
  chatDeleted?: (sessionId: string) => boolean
  /** The agent a chat runs on, so a released hold stays until its chat follows; absent, none is kept. */
  chatAgent?: (sessionId: string) => string | undefined
  /** The first session of the chat's /clear lineage. */
  rootOfSession?: (sessionId: string) => string
  now?: () => number
}

type PendingMove = {
  sessionId: string
  to: UsageLimitFallbackEntry
  from?: UsageLimitFallbackFrom
  clientMessageId: string
  turnItemId?: string
}

/** The chat's saved move, also one its owner released since: a run still follows it. */
const savedHold = (bot: Pick<Bot, 'fallbackHolds'>, sessionId: string) =>
  bot.fallbackHolds?.find((hold) => hold.sessionId === sessionId)

const withSavedMoves = (hold: BotFallbackHold, saved?: BotFallbackHold): BotFallbackHold => {
  const own = hold.moves ?? []
  const moves = [
    ...(saved?.moves ?? []).filter(
      (kept) => !own.some((move) => move.turnItemId === kept.turnItemId)
    ),
    ...own
  ].slice(-BOT_MAX_FALLBACK_HOLD_MOVES)
  return { ...hold, ...(moves.length ? { moves } : {}) }
}

export function createBotAgentFallback(deps: BotAgentFallbackDeps) {
  const now = deps.now ?? Date.now
  // Keyed to the fallback send itself, so a late commit stays Orca's and no other switch claims it.
  const pending = new Map<string, PendingMove>()
  /** Takes the move that send made; once it ran, an older one of the chat no longer can. */
  const take = (sessionId: string, clientMessageId: string): void => {
    for (const [id, move] of pending) {
      if (move.sessionId === sessionId) {
        pending.delete(id)
      }
      if (id === clientMessageId) {
        return
      }
    }
  }
  // A hold whose bot could not be saved yet still keeps its chat where it moved.
  const unsaved = new Map<string, { botId: string; agentChanges: number; hold: BotFallbackHold }>()
  const unsavedHold = (bot: Bot, sessionId: string): BotFallbackHold | undefined => {
    const entry = unsaved.get(sessionId)
    return entry?.botId !== bot.id
      ? undefined
      : deps.bots.agentChanges(bot.id) === entry.agentChanges
        ? entry.hold
        : { ...entry.hold, released: true }
  }
  const holdState = (bot: Bot, sessionId: string, provider: string) => {
    const hold = unsavedHold(bot, sessionId)
    return botFallbackHoldState(
      hold ? { agent: bot.agent, fallbackHolds: [hold] } : bot,
      sessionId,
      provider
    )
  }
  const record = async (
    session: AgentSessionRecord,
    bot: Bot,
    move: PendingMove,
    previousProvider?: string
  ): Promise<boolean> => {
    const { sessionId, providerSwitchedAtFence } = session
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
    const moved = unsaved.get(sessionId)?.hold.moves ?? []
    const moves = move.turnItemId
      ? [...moved, { turnItemId: move.turnItemId, clientMessageId: move.clientMessageId }]
      : moved
    unsaved.set(sessionId, {
      botId: bot.id,
      agentChanges: deps.bots.agentChanges(bot.id),
      hold: {
        sessionId,
        botAgent: bot.agent,
        to,
        entry: { ...move.to, agent: to },
        ...(providerSwitchedAtFence === undefined
          ? {}
          : { switchedAtFence: providerSwitchedAtFence }),
        ...(moves.length ? { moves } : {})
      }
    })
    const written = new Map<string, unknown>()
    await deps.bots.update(bot.id, (current) => {
      let holds = current.fallbackHolds
      // Any hold an earlier failed save left goes along.
      for (const [id, entry] of unsaved) {
        const hold = unsavedHold(current, id)
        if (hold) {
          holds = withFallbackHold(
            holds,
            withSavedMoves(hold, savedHold(current, id)),
            deps.chatDeleted,
            deps.chatAgent
          )
          written.set(id, entry)
        }
      }
      return { ...(lastFallback ? { lastFallback } : {}), fallbackHolds: holds }
    })
    for (const [id, entry] of written) {
      if (unsaved.get(id) === entry) {
        unsaved.delete(id)
      }
    }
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
      // A person who picked that model put the chat on its entry.
      session.lastModelPick === undefined &&
      session.options?.model !== undefined &&
      session.options.model === botEffectiveLaunchOptions(settings, bot).model &&
      holdState(bot, session.sessionId, session.provider) === undefined
    )
  }
  /** A chat that never moved, and whose agent and model nobody picked, is where it started, whatever
   *  the default model is now. */
  const neverMoved = (bot: Bot, owner: Bot, session: AgentSessionRecord): boolean =>
    session.provider === bot.agent &&
    session.providerSwitchedAtFence === undefined &&
    session.lastModelPick === undefined &&
    session.forkedFrom === undefined &&
    (deps.rootOfSession?.(session.sessionId) ?? session.sessionId) === session.sessionId &&
    (unsavedHold(owner, session.sessionId) ?? savedHold(owner, session.sessionId)) === undefined
  /** Whether a person picked the effort of an entry that names all the chat runs on. */
  const pickedEntryEffort = (bot: Bot, { provider, options, effortPicked }: AgentSessionRecord) =>
    effortPicked === true &&
    options?.effort !== undefined &&
    effectiveBotFallbackEntries(bot, deps.getSettings?.()).some(
      (entry) =>
        entry.agent === provider && entry.model === options.model && entry.effort === options.effort
    )
  /** The entry the chat's last move put it on, unless someone picked another agent, model or effort
   *  since. */
  const movedTo = (owner: Bot, session: AgentSessionRecord): BotFallbackEntry | undefined => {
    const { sessionId, provider, options } = session
    const hold = unsavedHold(owner, sessionId) ?? savedHold(owner, sessionId)
    return hold?.entry &&
      holdState(owner, sessionId, provider) === 'held' &&
      hold.switchedAtFence === session.providerSwitchedAtFence &&
      // A reported model or effort is no pick; an entry without a model is only ever reached by a switch,
      // which clears earlier picks.
      (hold.entry.model === undefined
        ? session.lastModelPick === undefined
        : hold.entry.model === options?.model) &&
      (hold.entry.effort === undefined
        ? session.effortPicked === undefined
        : hold.entry.effort === options?.effort)
      ? hold.entry
      : undefined
  }
  /** The bot a chat's fallback order starts from: a run on an agent its automation pins starts from
   *  that agent, and moves only when the automation opts in, since a person picked that agent.
   *  `pinnedModel`: the automation names the model too, so the run is never on a default. */
  const followed = (
    bot: Bot,
    session: AgentSessionRecord
  ): { bot: Bot; pinnedModel?: true } | null => {
    const target = deps.automationTargetOf?.(session.sessionId)
    if (target === 'deleted') {
      // Only a run on the bot's own agent is surely unpinned; any other may lack the opt-in.
      return session.provider === bot.agent ? { bot } : null
    }
    const setup = target?.botId === bot.id ? botAutomationSetup(target, bot) : null
    if (!setup?.own) {
      return { bot }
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
    return {
      bot: fallbackOrderIndex(order, pinned) === -1 ? botOnSetup(bot, setup) : bot,
      ...(pinned.model === undefined ? {} : { pinnedModel: true as const })
    }
  }
  const fallback: UsageLimitProviderFallback = {
    candidates: (session) => {
      const owner = deps.botOfRecord(session)
      const from = owner && followed(owner, session)
      return !from ||
        from.bot.paused ||
        deps.isWorker?.(session.sessionId) ||
        deps.lookAround?.botOfLook(session.sessionId) ||
        deps.lookAround?.botOfTidyUp(session.sessionId)
        ? []
        : remainingBotFallbackEntries(
            from.bot,
            {
              agent: session.provider,
              model: session.options?.model,
              effort: session.options?.effort
            },
            deps.getSettings?.(),
            movedTo(owner, session) ??
              (from.pinnedModel !== true &&
              !pickedEntryEffort(from.bot, session) &&
              (neverMoved(from.bot, owner, session) || onPrimaryDefault(from.bot, session))
                ? 'primary'
                : undefined)
          )
    },
    begin: (sessionId, to, clientMessageId, from, turnItemId) => {
      pending.set(clientMessageId, {
        sessionId,
        to,
        clientMessageId,
        ...(from ? { from } : {}),
        ...(turnItemId ? { turnItemId } : {})
      })
    },
    movedOn: (session, turnItemId) => {
      const bot = deps.botOfRecord(session)
      if (!bot) {
        return undefined
      }
      const sentFor = (hold?: BotFallbackHold) =>
        hold?.moves?.findLast((move) => move.turnItemId === turnItemId)?.clientMessageId
      return (
        sentFor(unsavedHold(bot, session.sessionId)) ?? sentFor(savedHold(bot, session.sessionId))
      )
    },
    sent: (session, clientMessageId) => {
      const move = pending.get(clientMessageId)
      const bot = deps.botOfRecord(session)
      // A move to another agent is recorded once its harness switch commits, when that agent runs;
      // one to another model of the same agent never switches, so its taken send records it.
      if (move?.sessionId !== session.sessionId || move.from?.agent !== move.to.agent || !bot) {
        return
      }
      take(session.sessionId, clientMessageId)
      void record(session, bot, move).catch((error: unknown) => {
        console.warn('[bots] the fallback move could not be recorded', bot.id, error)
      })
    },
    abort: (_sessionId, clientMessageId) => {
      pending.delete(clientMessageId)
    }
  }
  return {
    fallback,
    holdState,
    /** The chat just switched agent: whether a usage limit caused it, which is then recorded on the
     *  bot as the agent that ran. The bot's own agent is never changed by it. */
    async switched(
      session: AgentSessionRecord,
      previousProvider: string | undefined,
      clientMessageId?: string
    ): Promise<boolean> {
      const move = clientMessageId === undefined ? undefined : pending.get(clientMessageId)
      if (clientMessageId === undefined || move?.sessionId !== session.sessionId) {
        return false
      }
      take(session.sessionId, clientMessageId)
      const bot = deps.botOfRecord(session)
      if (move.to.agent !== session.provider || !bot || previousProvider === undefined) {
        return false
      }
      return record(session, bot, move, previousProvider)
    }
  }
}

/** A bot chat's turn failed, or its send was refused before any turn: when its agent could not start,
 *  ended mid-turn or lost its provider, the chat moves on as a usage limit moves it. Any other failure,
 *  or a chat with no list, stays put. Resolves to what became of the move. */
export function moveBotChatOffUnresponsiveAgent(
  failure: Pick<
    StructuredAgentSessionRequestFailure,
    'sessionId' | 'kind' | 'id' | 'clientMessageId' | 'death'
  >,
  host: Pick<StructuredAgentSessionHost, 'usageLimitContinue' | 'serialize'> | null
): Promise<UsageLimitFallbackOutcome> {
  // A refused send is read by its message id; `id` is already its journal item key.
  const refusedSend = failure.kind === 'refused-send' ? failure.clientMessageId : undefined
  if (!host || (failure.kind === 'refused-send' && !refusedSend)) {
    return Promise.resolve('none')
  }
  const { fallback } = host.usageLimitContinue
  // Marked at once: a run on this turn may read its end before the move is decided.
  const decided =
    failure.kind === 'turn' ? fallback.expectMove(failure.sessionId, failure.id) : undefined
  // A crash is reported before its exit cleanup saves the interrupted turn the cut reads.
  const exitSaved = failure.death
    ? host.serialize(failure.sessionId, async () => {})
    : Promise.resolve()
  return exitSaved
    .then(() =>
      fallback.moveUnresponsive(failure.sessionId, refusedSend ? { refusedSend } : undefined)
    )
    .catch((error: unknown) => {
      console.warn('[bots] could not move a chat to its fallback agent', error)
      return 'none' as const
    })
    .finally(() => decided?.())
}
