// What the cloud offers comes with its first answer after Orca starts, normally within seconds.
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import type { ConnectorCloud } from './connector-cloud'

const WAIT_MS = 5_000
const LOOK_AGAIN_MS = 100

/** Waits for it, if one can come; whether it is still missing then. */
export async function missesFirstAnswer(
  cloud: Pick<ConnectorCloud, 'awaitsFirstAnswer'>,
  signal = new AbortController().signal
): Promise<boolean> {
  const until = performance.now() + WAIT_MS
  while (cloud.awaitsFirstAnswer() && performance.now() < until && !signal.aborted) {
    await delayUnlessAborted(LOOK_AGAIN_MS, signal)
  }
  return cloud.awaitsFirstAnswer()
}
