import { randomUUID } from 'node:crypto'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { sleep } from '#shared/timers/sleep'
import {
  deferUntilWslDistroRunning,
  listConfirmedRunningWslDistros,
  wasWslDistroWokenSince
} from '../../../wsl/discovery/wsl-background-distro-gate'

/** A distro a click just started: when lists may not name it yet, nor its file share answer. */
const START_RETRY_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000]
const JUST_STARTED_MS = 30_000

/** Until it runs for another reason; starts nothing. */
export async function waitForStoppedDistro(distro: string, signal?: AbortSignal): Promise<void> {
  let cancel: (() => void) | undefined
  let waiting = true
  const relistAfterStart = async (): Promise<void> => {
    for (const delay of START_RETRY_DELAYS_MS) {
      // The start's own notice may have come before this wait, while its distro still booted.
      if (!wasWslDistroWokenSince(distro, performance.now() - JUST_STARTED_MS)) {
        return
      }
      await sleep(delay)
      if (!waiting) {
        return
      }
      // A list that names the distro ends the wait.
      await listConfirmedRunningWslDistros({ startedAfter: performance.now() })
    }
  }
  try {
    await waitForPromiseWithSignal(
      new Promise<void>((ready) => {
        cancel = deferUntilWslDistroRunning(distro, `runtime-file-watch:${randomUUID()}`, ready)
        void relistAfterStart()
      }),
      signal
    )
  } finally {
    waiting = false
    cancel?.()
  }
}

/** Waits before the next try at a just-started distro's folder; false once the tries are spent. */
export async function waitForDistroShare(attempt: number, signal?: AbortSignal): Promise<boolean> {
  const delay = START_RETRY_DELAYS_MS[attempt + 1]
  if (delay === undefined) {
    return false
  }
  await waitForPromiseWithSignal(sleep(delay), signal)
  return true
}
