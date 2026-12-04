import { withBackgroundRun, type LookAroundRun } from './bot-look-around-state'
import { TIDY_UP_FAILURES, tidyNowRefusal, type BotTidyUpState } from './bot-memory-tidy-up'
import type { TidyNowRefusal } from '../../shared/bots/bot-tidy-up'
import type { Bot } from '../../shared/bot-types'
import { settleLateTidyUpApply, type Applying, type Run } from './bot-memory-tidy-up-completion'
import type { TidyUpHistoryReads } from './bot-memory-tidy-up-reply'

const MAX_RUNS = 30

export function beginTidyUp(state: BotTidyUpState, sessionId: string, now: number): BotTidyUpState {
  return withBackgroundRun(state, sessionId, now, MAX_RUNS)
}

/** Before any run applied, where reading starts is kept first, so a run that fails, can't read its
 *  chats, or is cut off by a restart never moves the next one's start later. */
export function firstScanStart(state: BotTidyUpState, scanStart: number): BotTidyUpState {
  return state.through === undefined && state.firstFrom === undefined
    ? { ...state, firstFrom: scanStart }
    : state
}

/** Where a run's chat reading starts: its watermark, its first read's start, or the lookback. */
export function scanStartOf(state: BotTidyUpState, startedAt: number, lookback: number): number {
  return state.through ?? state.firstFrom ?? startedAt - lookback
}

/** End every run a restart cut off: recorded without an end, by a process that is not this one. */
export function closeCutOffTidyUps(
  abandoned: readonly { botId: string; sessionId: string }[],
  now: number,
  change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState) => void
): void {
  for (const { botId, sessionId } of abandoned) {
    const cutOff = { error: TIDY_UP_FAILURES.unfinished, alerted: false }
    change(botId, (state) => endTidyUp(state, sessionId, now, cutOff))
  }
}

export type TidyUpProgress = {
  through: number
  pendingChats?: BotTidyUpState['pendingChats']
  pausedDraft?: BotTidyUpState['pausedDraft']
}

/** Applying a partial draft retains the original input for the next run. */
export function tidyUpProgress(
  prior: BotTidyUpState,
  scan: { from: number; until: number; sessionIds: string[] },
  pilot: boolean,
  reread: boolean
): TidyUpProgress {
  const { from, until, sessionIds } = scan
  const pendingChats =
    reread && sessionIds.length > 0
      ? { until, sessionIds, ...(pilot ? { pilot: true as const } : {}) }
      : undefined
  const interruptedDraft =
    prior.pendingChats && !prior.pendingChats.pilot ? { ...prior.pendingChats, from } : undefined
  return {
    through: pendingChats ? from : until,
    pendingChats,
    pausedDraft: pilot ? (prior.pausedDraft ?? interruptedDraft) : undefined
  }
}

export function endTidyUp(
  state: BotTidyUpState,
  sessionId: string,
  now: number,
  outcome: { error: string; alerted: boolean; asleep?: boolean } | TidyUpProgress
): BotTidyUpState {
  const failure: Partial<LookAroundRun> =
    'error' in outcome
      ? {
          error: outcome.error,
          ...(outcome.alerted ? { alerted: true as const } : {}),
          ...(outcome.asleep ? { asleep: true as const } : {})
        }
      : {}
  return {
    ...state,
    runs: state.runs.map((run) =>
      run.sessionId === sessionId && run.endedAt === undefined
        ? { ...run, endedAt: now, ...failure }
        : run
    ),
    ...('through' in outcome ? { ...outcome, lastAppliedAt: now } : {})
  }
}

/** A run still applying when it ended keeps reconciling in the background; its slot is dropped. */
export function reconcileLateApply(
  pending: { run: Run; applying: Applying; readAt: number; sessionIds: string[] },
  window: { from: number; until: number },
  prior: { prior: BotTidyUpState; pilot: boolean } | null,
  failure: string,
  history: TidyUpHistoryReads,
  slots: { drop: (botId: string) => void },
  deps: Parameters<typeof settleLateTidyUpApply>[0]
): void {
  const { run, applying, readAt, sessionIds } = pending
  void settleLateTidyUpApply(deps, {
    run,
    applying,
    readAt,
    sessionIds,
    scan: window,
    replay: prior,
    failure,
    history,
    drop: () => slots.drop(run.bot.id)
  }).catch((error: unknown) => console.warn('[bots] could not reconcile a late Tidy-up', error))
}

/** Settings' and the phone's Tidy now: a run now, on whatever chats are new, even none. */
export function beginTidyNow(
  botId: string,
  deps: { bots: () => readonly Bot[] },
  slots: {
    waiting: (botId: string) => boolean
    holds: (botId: string) => boolean
    promote: (botId: string) => void
  },
  busy: (bot: Bot) => boolean,
  run: (bot: Bot) => void
): { started: true } | { refused: TidyNowRefusal } {
  const bot = deps.bots().find((entry) => entry.id === botId)
  const waiting = bot !== undefined && slots.waiting(bot.id)
  const refusal = tidyNowRefusal(bot, {
    running: bot ? slots.holds(bot.id) && !waiting : false,
    busy: bot ? busy(bot) : false
  })
  if (!bot || refusal) {
    return { refused: refusal ?? 'not_found' }
  }
  // A run waiting for a slot becomes this Tidy now, and goes next.
  if (waiting) {
    slots.promote(bot.id)
  } else {
    run(bot)
  }
  return { started: true }
}
