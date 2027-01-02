// Starts each bot's looks: on its Look around hours, and on Look now (Settings, or a bot's onboarding).
// A look is a new conversation in the bot's home whose session the store records before it starts,
// which is how its launch, its tool calls and Orca's own commands know it may only read.
import { botFailure, botFailureEnglishTable } from '#shared/bots/core/bot-failure-copy'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { randomUUID } from 'node:crypto'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import type { Bot } from '#shared/bot-types'
import { botLookAround, lookAroundSupported } from '#shared/bots/look-around/bot-look-around'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'
import type { LookUsageLimit } from '../automations/bot-background-run-history'
import { LOOK_AROUND_SUGGEST_TOOL } from '../bot-look-around-policy'
import { botOrcaCliCommand } from '../turns/bot-orca-cli-command'
import type { BotLookAroundRunnerDeps } from './bot-look-around-runner-deps'
import {
  beginRun,
  continuable,
  endRun,
  lookHistory,
  withoutBackgroundRun,
  type BotLookState
} from './bot-look-around-state'
import {
  failedLooksInARow,
  LOOK_FAILURES_TO_TURN_OFF,
  lookFailureIsQuiet,
  supersededLimitedLooks,
  usageLimitAlreadyNoted
} from './bot-look-around-failures'
import { lookAroundPrompt } from './bot-look-around-prompt'
import { lookAroundDueAt } from './bot-look-around-schedule'
import {
  awaitRunEnd,
  stopIfKept,
  runGate,
  type RunStart,
  startWithinLimit,
  turnFailed,
  watchBackgroundRun
} from '../automations/bot-background-run'
import { UnsettledBotSessions } from '../chats/bot-unsettled-sessions'

/** A look still going after this long awake is stopped on its host and recorded as stopped. */
const LOOK_RUN_LIMIT_MS = 10 * 60 * 1000
const LOOK_FAILURE_CODES = {
  unfinished: botFailure('lookUnfinished'),
  timedOut: botFailure('lookTimedOut', { minutes: LOOK_RUN_LIMIT_MS / 60_000 }),
  interrupted: botFailure('lookInterrupted'),
  couldNotStart: botFailure('lookCouldNotStart'),
  asleep: botFailure('lookAsleep')
}

const LOOK_FAILURES = botFailureEnglishTable(LOOK_FAILURE_CODES)

type LookNowRefusal = 'not_found' | 'unsupported' | 'off' | 'paused' | 'running'
type LookNowOutcome = { started: true } | { refused: LookNowRefusal }

function failureOf(ended: BotTurnEnd | 'timed_out'): string | undefined {
  if (ended === 'timed_out') {
    return LOOK_FAILURES.timedOut
  }
  return 'outcome' in ended && ended.outcome === 'success' ? undefined : LOOK_FAILURES.unfinished
}

export class BotLookAroundRunner {
  /** Bots with a look running in this process. */
  private readonly running = new Set<string>()
  private readonly unsettled: UnsettledBotSessions
  private ticking = false
  private checkedAbandoned = false
  /** Looks this process started; only a recorded run outside it was cut off by a restart. */
  private readonly ownSessions = new Map<string, { botId: string; clientMessageId: string }>()

  constructor(private readonly deps: BotLookAroundRunnerDeps) {
    this.unsettled = deps.unsettled ?? new UnsettledBotSessions()
  }

  private isRunning(botId: string): boolean {
    return this.running.has(botId) || this.unsettled.has(botId, this.deps.turnRunning)
  }

  ownsOpening(botId: string, sessionId: string, clientMessageId: string): boolean {
    const opening = this.ownSessions.get(sessionId)
    return (
      opening?.botId === botId &&
      opening.clientMessageId === clientMessageId &&
      this.deps.store
        .get(botId)
        .runs.some((run) => run.sessionId === sessionId && run.endedAt === undefined)
    )
  }

  private change(botId: string, next: (state: BotLookState) => BotLookState): void {
    this.deps.store.update(botId, (state) => ({ state: next(state), result: null }))
  }

  /** Called on the automation scheduler's tick. */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      const now = this.deps.now()
      const bots = this.deps.bots()
      this.unsettled.prune(this.deps.turnRunning)
      this.closeAbandoned(this.deps.allBots(), now)
      // Read every tick while a bot looks around, so the awake clock keeps sampling and sees a
      // sleep even on a host with no power events.
      const settled = bots.some((bot) => botLookAround(bot).on) && this.deps.power.settled()
      const due: { bot: Bot; slot: number }[] = []
      for (const bot of bots) {
        const setting = botLookAround(bot)
        if (
          !setting.on ||
          bot.paused ||
          !lookAroundSupported(bot.agent) ||
          this.isRunning(bot.id)
        ) {
          continue
        }
        const state = this.deps.store.get(bot.id)
        if (state.armedAt === undefined) {
          if (await this.deps.hadConversation(bot).catch(() => false)) {
            this.change(bot.id, (current) => ({ ...current, armedAt: current.armedAt ?? now }))
          }
          continue
        }
        const account = this.deps.selectedAccount?.(bot.agent)
        const slot = lookAroundDueAt(bot, state, now, true, account)
        const limited = state.runs.findLast((run) => run.endedAt !== undefined)
        // Only the slot the limited look took finishes in its chat; later slots are their own.
        if (
          slot !== null &&
          !(
            continuable(state, limited) &&
            limited.startedAt >= slot &&
            (await this.deps.usageLimitContinues(limited.sessionId).catch(() => false))
          )
        ) {
          due.push({ bot, slot })
        }
      }
      // Never in a dark wake, where the host sleeps again within seconds and the look is cut off.
      // On a Mac the full-wake check asks the system, so it runs only when a look is due.
      if (settled && due.length > 0 && (await this.deps.power.checkFullWake())) {
        for (const [index, { bot, slot }] of due.entries()) {
          if (index > 0) {
            await yieldToEventLoop()
          }
          if (!this.isRunning(bot.id)) {
            void this.run(bot, slot)
          }
        }
      }
    } finally {
      this.ticking = false
    }
  }

  /** Starts a look now, as Settings' Look now and a new bot's onboarding do. */
  lookNow(botId: string): LookNowOutcome {
    const bot = this.deps.bots().find((entry) => entry.id === botId)
    const refusal: LookNowRefusal | null = !bot
      ? 'not_found'
      : !lookAroundSupported(bot.agent)
        ? 'unsupported'
        : !botLookAround(bot).on
          ? 'off'
          : bot.paused
            ? 'paused'
            : this.isRunning(bot.id)
              ? 'running'
              : null
    if (!bot || refusal) {
      return { refused: refusal ?? 'not_found' }
    }
    const now = this.deps.now()
    // Asking for a look is a conversation of its own, so it arms the schedule too.
    this.change(bot.id, (state) => ({ ...state, armedAt: state.armedAt ?? now }))
    void this.run(bot)
    return { started: true }
  }

  private closeAbandoned(bots: readonly Bot[], now: number): void {
    if (this.checkedAbandoned) {
      return
    }
    this.checkedAbandoned = true
    const { sessions, turnRunning } = this.deps
    for (const bot of bots) {
      for (const run of this.deps.store.get(bot.id).runs) {
        if (run.endedAt === undefined && !this.ownSessions.has(run.sessionId)) {
          this.change(bot.id, (state) =>
            endRun(state, run.sessionId, now, LOOK_FAILURES.interrupted)
          )
          this.unsettled.finish(bot.id, run.sessionId, turnRunning, sessions.release)
        }
      }
    }
  }

  /** The bot as it is now still has this slot due: on, not paused, able to look, and owed the
   *  slot, judged without the look being admitted. */
  private mayStart(botId: string, sessionId: string, slot: number): boolean {
    const bot = this.deps.bots().find((entry) => entry.id === botId)
    if (!bot || !botLookAround(bot).on || bot.paused || !lookAroundSupported(bot.agent)) {
      return false
    }
    const state = withoutBackgroundRun(this.deps.store.get(botId), sessionId)
    return (
      lookAroundDueAt(bot, state, this.deps.now(), true, this.deps.selectedAccount?.(bot.agent)) ===
      slot
    )
  }

  /** `slot` is the scheduled slot it takes; Look now has none and is never held back. */
  private async run(bot: Bot, slot?: number): Promise<void> {
    const sessionId = randomUUID()
    this.running.add(bot.id)
    let failed: boolean
    try {
      failed = await this.runRegistered(bot, sessionId, slot)
    } finally {
      this.ownSessions.delete(sessionId)
      this.running.delete(bot.id)
      const { sessions, store, turnRunning } = this.deps
      if (store.get(bot.id).runs.some((run) => run.sessionId === sessionId)) {
        this.unsettled.finish(bot.id, sessionId, turnRunning, sessions.release)
      } else {
        void sessions.release(sessionId)
      }
    }
    const superseded = supersededLimitedLooks(this.deps.store.get(bot.id).runs)
    this.deps.closeSupersededLooks(superseded).catch((error: unknown) => {
      console.warn('[bots] could not close a superseded look', error)
    })
    if (failed && failedLooksInARow(this.deps.store.get(bot.id)) >= LOOK_FAILURES_TO_TURN_OFF) {
      await this.deps.turnOff(bot).catch((error: unknown) => {
        console.warn('[bots] could not turn off a failing Look around', error)
      })
    }
  }

  private async runRegistered(bot: Bot, sessionId: string, slot?: number): Promise<boolean> {
    const startedAt = this.deps.now()
    const text = lookAroundPrompt({
      agent: bot.agent,
      focus: botLookAround(bot).focus,
      history: lookHistory(this.deps.store.get(bot.id), startedAt),
      cliCommand: botOrcaCliCommand(bot.agent, { executionHostId: LOCAL_EXECUTION_HOST_ID }),
      ...(bot.agent === 'claude' ? { suggestTool: LOOK_AROUND_SUGGEST_TOOL } : {})
    })
    // Recorded before the session exists, so its launch already knows it only reads.
    let before: BotLookState | undefined
    this.change(bot.id, (state) => beginRun((before = state), sessionId, startedAt))
    const clientMessageId = randomUUID()
    this.ownSessions.set(sessionId, { botId: bot.id, clientMessageId })
    const watch = watchBackgroundRun(this.deps.power, sessionId)
    let failure: string | undefined
    let notifies = false
    let usageLimited: LookUsageLimit | undefined
    const gate = runGate(this.deps.power, {
      scheduled: slot !== undefined,
      mayStart: () => slot !== undefined && this.mayStart(bot.id, sessionId, slot)
    })
    let start: RunStart | undefined
    try {
      // The ten minutes run from here, where the look is recorded and the host held awake.
      start = startWithinLimit(
        watch,
        {
          setup: () => this.deps.watchTurns(),
          start: async () => {
            await gate.beforeFirstMessage()
            const send = await this.deps.sessions.startConversation(bot, {
              text,
              title: 'Look around',
              sessionId,
              run: { messageId: clientMessageId },
              beforeFirstMessage: gate.beforeFirstMessage,
              beforeDelivery: gate.beforeDelivery,
              actsFor: { actsFor: [...OWNER_ACTS_FOR] }
            })
            gate.afterStart()
            return send
          },
          stopTurn: () => this.deps.stopTurn(sessionId)
        },
        LOOK_RUN_LIMIT_MS
      )
      gate.attach(start)
      const ended = await awaitRunEnd(watch, this.deps, sessionId, start)
      failure = failureOf(ended)
      notifies = turnFailed(ended)
      if (notifies) {
        usageLimited = (await this.deps.usageLimitOf(sessionId).catch(() => null)) ?? undefined
      }
    } catch (error) {
      if (!gate.deferred()) {
        console.warn('[bots] look-around could not run', error)
        failure = LOOK_FAILURES.couldNotStart
      }
      await stopIfKept(gate, this.deps, sessionId, start)
    } finally {
      gate.finish()
      start?.dispose()
      // Sleep is tracked through the stop at the limit, up to here.
      const asleep = failure !== undefined && watch.slept()
      const deferred = gate.deferred()
      watch.end()
      if (asleep) {
        failure = LOOK_FAILURES.asleep
        notifies = false
      }
      this.change(bot.id, (state) =>
        deferred
          ? withoutBackgroundRun(state, sessionId, before)
          : endRun(
              state,
              sessionId,
              this.deps.now(),
              failure,
              notifies &&
                !lookFailureIsQuiet(state, sessionId) &&
                !(usageLimited && usageLimitAlreadyNoted(state.runs)),
              asleep,
              usageLimited
            )
      )
    }
    return failure !== undefined && !gate.deferred()
  }
}
