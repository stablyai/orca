import { withBackgroundRun, type LookAroundRun } from './bot-look-around-state'
import type { BotTidyUpState } from './bot-memory-tidy-up'

const MAX_RUNS = 30

export function beginTidyUp(state: BotTidyUpState, sessionId: string, now: number): BotTidyUpState {
  return withBackgroundRun(state, sessionId, now, MAX_RUNS)
}

export type TidyUpProgress = {
  through: number
  pendingChats?: BotTidyUpState['pendingChats']
}

/** Applying a partial draft retains the original input for the next run. */
export function tidyUpProgress(
  from: number,
  until: number,
  sessionIds: string[],
  reread: boolean
): TidyUpProgress {
  return reread && sessionIds.length > 0
    ? { through: from, pendingChats: { until, sessionIds } }
    : { through: until }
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
    ...('through' in outcome
      ? { through: outcome.through, pendingChats: outcome.pendingChats, lastAppliedAt: now }
      : {})
  }
}
