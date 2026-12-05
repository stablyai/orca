// How a look ended, in the words its run records: the failures the runner writes and the one a
// finished turn left.
import { botFailure, botFailureEnglishTable } from '../../shared/bots/bot-failure-copy'
import type { BotTurnEnd } from './bot-run-turn-watch'

/** A look still going after this long awake is stopped on its host and recorded as stopped. */
export const LOOK_RUN_LIMIT_MS = 10 * 60 * 1000

export const LOOK_FAILURE_CODES = {
  unfinished: botFailure('lookUnfinished'),
  timedOut: botFailure('lookTimedOut', { minutes: LOOK_RUN_LIMIT_MS / 60_000 }),
  interrupted: botFailure('lookInterrupted'),
  couldNotStart: botFailure('lookCouldNotStart'),
  asleep: botFailure('lookAsleep')
}

export const LOOK_FAILURES = botFailureEnglishTable(LOOK_FAILURE_CODES)

export function lookFailureOf(ended: BotTurnEnd | 'timed_out'): string | undefined {
  if (ended === 'timed_out') {
    return LOOK_FAILURES.timedOut
  }
  return 'outcome' in ended && ended.outcome === 'success' ? undefined : LOOK_FAILURES.unfinished
}
