// A tidy-up run's last message, or why it has none, and its bounded local apply.
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import type { Bot } from '../../shared/bot-types'
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import { tidyUpChangeCount } from '../../shared/bots/bot-tidy-up'
import {
  type BackgroundRunWatch,
  awaitRunEnd,
  type RunGate,
  type RunStart,
  startWithinLimit,
  turnFailed,
  withLimit
} from './bot-background-run'
import {
  type BotTidyUpState,
  endTidyUp,
  TIDY_UP_FAILURES,
  TIDY_UP_RUN_LIMIT_MS,
  tidyUpRunSummary,
  type TidyUpApplied
} from './bot-memory-tidy-up'
import type { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
import { failedLooksInARow, LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import { tidyUpFailureIsQuiet, tidyUpRunsSinceOn } from './bot-memory-tidy-up-failures'
import { tidyUpState } from './bot-memory-tidy-up'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { refuseWhileHostShutsDown, TIDY_UP_APPLY_LIMIT_MS, TidyUpReads } from './bot-tidy-up-slots'

export type TidyUpFailed = { error: string; alerted: boolean; asleep?: boolean }
const TIDY_UP_APPLY_TIMED_OUT = 'tidy-up apply ran past its limit'

/** Starts a tidy-up conversation under the run's awake-time limit and gate. */
export function startTidyUpTurn(
  watch: BackgroundRunWatch,
  deps: Pick<BotTidyUpRunnerDeps, 'watchTurns' | 'sessions' | 'stopTurn'>,
  gate: RunGate,
  run: { bot: Bot; sessionId: string; prompt: string }
): RunStart {
  return startWithinLimit(
    watch,
    {
      setup: () => deps.watchTurns(),
      start: async () => {
        await gate.beforeFirstMessage()
        // Setup awaited since the last check: a host shutting down now gets no session.
        refuseWhileHostShutsDown()
        const send = await deps.sessions.startConversation(run.bot, {
          sessionId: run.sessionId,
          text: run.prompt,
          beforeFirstMessage: gate.beforeFirstMessage,
          beforeDelivery: gate.beforeDelivery,
          title: 'Tidy-up',
          actsFor: { actsFor: [...OWNER_ACTS_FOR] }
        })
        gate.afterStart()
        return send
      },
      stopTurn: () => deps.stopTurn(run.sessionId)
    },
    TIDY_UP_RUN_LIMIT_MS
  )
}

export async function tidyUpReply(
  watch: BackgroundRunWatch,
  host: Parameters<typeof awaitRunEnd>[1],
  sessionId: string,
  start: RunStart
): Promise<{ text: string } | TidyUpFailed> {
  const ended = await awaitRunEnd(watch, host, sessionId, start)
  if (ended !== 'timed_out' && 'outcome' in ended && ended.outcome === 'success') {
    return { text: ended.message }
  }
  return ended === 'timed_out'
    ? { error: TIDY_UP_FAILURES.timedOut, alerted: false }
    : { error: TIDY_UP_FAILURES.unfinished, alerted: turnFailed(ended) }
}

export type TidyUpAppliedOutcome = Awaited<ReturnType<typeof applyTidyUpDraft>>
const LATE_HISTORY_READ_LIMIT_MS = 10 * 1000

/** Runs local apply and history read under a bounded awake-time deadline, fencing late writes on timeout. */
export async function applyTidyUpReply(
  deps: Pick<BotTidyUpRunnerDeps, 'power' | 'memory' | 'fs' | 'salvage'>,
  apply: (
    deps: Pick<BotTidyUpRunnerDeps, 'memory' | 'fs' | 'salvage'>,
    run: { botId: string; folder: string; reply: string; signal?: AbortSignal }
  ) => ReturnType<typeof applyTidyUpDraft>,
  run: { botId: string; folder: string; reply: string; readAt: number; releaseSlot?: () => void }
): Promise<{
  ended: TidyUpFailed | { through: number }
  applied: TidyUpApplied | null
  historyRows: BotMemoryHistoryRow[]
  pendingApply: Promise<TidyUpAppliedOutcome> | null
}> {
  const applyLimit = new TidyUpReads(deps.power, TIDY_UP_APPLY_LIMIT_MS, TIDY_UP_APPLY_TIMED_OUT)
  let settled = false
  const applying = apply(deps, {
    botId: run.botId,
    folder: run.folder,
    reply: run.reply,
    signal: applyLimit.signal
  })
  void applying.then(
    () => (settled = true),
    () => (settled = true)
  )
  try {
    const outcome = await applyLimit.read(applying)
    if ('error' in outcome) {
      return { ended: outcome, applied: null, historyRows: [], pendingApply: null }
    }
    const ended = outcome.opsFailed
      ? { error: outcome.opsFailed, alerted: false }
      : { through: run.readAt }
    // Applied, so the run can start nothing more: its slot goes before the row read.
    run.releaseSlot?.()
    // Its own row, read now: a summary without it only loses its Undo link.
    const historyRead = deps.memory.history(run.botId).catch(() => [])
    const historyRows = await applyLimit.read(historyRead).catch(() => [])
    return { ended, applied: outcome, historyRows, pendingApply: null }
  } catch (error) {
    console.warn('[bots] tidy-up could not apply', error)
    return {
      ended: {
        error: applyLimit.timedOut() ? TIDY_UP_FAILURES.timedOut : TIDY_UP_FAILURES.notApplied,
        alerted: false
      },
      applied: null,
      historyRows: [],
      pendingApply: settled ? null : applying
    }
  } finally {
    applyLimit.end()
  }
}

/** Records a finished tidy-up run in the bot's state and posts a Home Chat note if it changed memory. */
export function recordTidyUpEnd(
  input: {
    bot: Bot
    current: Bot
    sessionId: string
    startedAt: number
    chatCount: number
    now: number
    ended: TidyUpFailed | { through: number }
    applied: TidyUpApplied | null
    historyRows: BotMemoryHistoryRow[]
  },
  change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState | null) => void,
  noteTidied: BotTidyUpRunnerDeps['noteTidied']
): void {
  const { bot, current, sessionId, startedAt, chatCount, now, ended, applied, historyRows } = input
  const summary =
    applied && tidyUpRunSummary(historyRows, applied, { startedAt, chats: chatCount, now })
  change(bot.id, (state) => {
    const quiet =
      'error' in ended && ended.alerted && tidyUpFailureIsQuiet(state, current, sessionId)
    const ending = quiet ? { ...ended, alerted: false } : ended
    const closed = endTidyUp(state, sessionId, now, ending)
    // Once a run applied, its watermark is where reading starts.
    const { firstFrom: _firstFrom, ...onward } = closed
    const next = 'through' in ending ? onward : closed
    return summary ? { ...next, last: summary } : next
  })
  if (summary) {
    noteTidied(bot, { botId: bot.id, changes: tidyUpChangeCount(summary) })
  }
}

/** Reconciles an already-timed-out run when an in-flight disk write still committed afterward. */
export async function reconcileLateTidyUpApply(
  outcome: TidyUpAppliedOutcome,
  input: {
    bot: Bot
    sessionId: string
    startedAt: number
    chatCount: number
    readAt: number
    deps: Pick<BotTidyUpRunnerDeps, 'memory' | 'noteTidied' | 'now'>
    change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState | null) => void
  }
): Promise<void> {
  if ('error' in outcome) {
    return
  }
  const { bot, sessionId, startedAt, chatCount, readAt, deps, change } = input
  const read = await withLimit(
    deps.memory.history(bot.id).catch(() => []),
    LATE_HISTORY_READ_LIMIT_MS
  )
  const historyRows = read === 'timed_out' ? [] : read
  const now = deps.now()
  const summary = tidyUpRunSummary(historyRows, outcome, { startedAt, chats: chatCount, now })
  change(bot.id, (state) => {
    const runs = state.runs.map((run) => {
      if (run.sessionId !== sessionId) {
        return run
      }
      const { error: _error, alerted: _alerted, asleep: _asleep, ...base } = run
      return outcome.opsFailed
        ? { ...base, endedAt: now, error: outcome.opsFailed }
        : { ...base, endedAt: now }
    })
    const { firstFrom: _firstFrom, ...withoutFirst } = { ...state, runs }
    const next = outcome.opsFailed
      ? { ...state, runs }
      : { ...withoutFirst, through: Math.max(state.through ?? 0, readAt) }
    return summary ? { ...next, last: summary } : next
  })
  if (summary) {
    deps.noteTidied(bot, { botId: bot.id, changes: tidyUpChangeCount(summary) })
  }
}

/** Turns Tidy-up off if the bot has hit the consecutive-failure streak since it was turned on. */
export async function turnOffIfTidyUpFailedStreak(
  deps: Pick<BotTidyUpRunnerDeps, 'store' | 'turnOff'>,
  bot: Bot,
  current: Bot,
  error: string
): Promise<void> {
  const runs = tidyUpRunsSinceOn(tidyUpState(deps.store.get(bot.id)), current)
  if (failedLooksInARow(runs) >= LOOK_FAILURES_TO_TURN_OFF) {
    await deps.turnOff(bot, error).catch((err: unknown) => {
      console.warn('[bots] could not turn off a failing Tidy-up', err)
    })
  }
}

/** Settles a timed-out apply in the background, reconciling late commits, failure streak, and hold drop. */
export function settlePendingTidyUpApply(
  pending: Promise<TidyUpAppliedOutcome>,
  input: {
    bot: Bot
    sessionId: string
    startedAt: number
    chatCount: number
    readAt: number
    fallbackError: string
    deps: Pick<BotTidyUpRunnerDeps, 'memory' | 'noteTidied' | 'now'>
    change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState | null) => void
    maybeTurnOff: (error: string) => Promise<void>
    drop: () => void
  }
): void {
  void pending
    .then(
      async (late) => {
        await reconcileLateTidyUpApply(late, input)
        const lateError = 'error' in late ? input.fallbackError : late.opsFailed
        if (lateError) {
          await input.maybeTurnOff(lateError)
        }
      },
      () => input.maybeTurnOff(input.fallbackError)
    )
    .catch(() => undefined)
    .finally(input.drop)
}
