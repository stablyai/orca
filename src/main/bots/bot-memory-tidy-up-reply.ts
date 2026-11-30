// A tidy-up run's last message, or why it has none.
import {
  type BackgroundRunWatch,
  awaitRunEnd,
  type RunStart,
  turnFailed
} from './bot-background-run'
import { TIDY_UP_FAILURES } from './bot-memory-tidy-up'

export type TidyUpFailed = { error: string; alerted: boolean; asleep?: boolean }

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
