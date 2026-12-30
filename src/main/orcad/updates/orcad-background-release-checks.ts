import { setTimeout as delay } from 'node:timers/promises'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '#shared/updater/automatic-update-mode'

// After startup work, and late enough for a boot-time network to be up.
const FIRST_CHECK_DELAY_MS = 30_000
const FAILED_CHECK_RETRY_MS = 15 * 60_000

/** Checks shortly after startup and then on the desktop's schedule, until `signal` aborts. Never rejects. */
export async function runOrcadBackgroundChecks(options: {
  /** False when it got no answer. `keepFailure` leaves a failed update's reason for the client waiting on it. */
  check: (options: { keepFailure: boolean }) => Promise<boolean>
  isEnabled: () => boolean
  signal: AbortSignal
}): Promise<void> {
  let waitMs = FIRST_CHECK_DELAY_MS
  let keepFailure = true
  while (await waited(waitMs, options.signal)) {
    const answered =
      !options.isEnabled() || (await options.check({ keepFailure }).catch(() => false))
    keepFailure = false
    waitMs = answered ? AUTO_UPDATE_CHECK_INTERVAL_MS : FAILED_CHECK_RETRY_MS
  }
}

function waited(ms: number, signal: AbortSignal): Promise<boolean> {
  return delay(ms, true, { signal, ref: false }).catch(() => false)
}
