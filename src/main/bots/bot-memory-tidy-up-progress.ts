import { withBackgroundRun, type LookAroundRun } from './bot-look-around-state'
import type { BotTidyUpState } from './bot-memory-tidy-up'

const MAX_RUNS = 30

export function beginTidyUp(state: BotTidyUpState, sessionId: string, now: number): BotTidyUpState {
  return withBackgroundRun(state, sessionId, now, MAX_RUNS)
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
