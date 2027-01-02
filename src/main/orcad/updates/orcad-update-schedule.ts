import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS
} from '#shared/updater/automatic-update-mode'
import { QUIET_BEFORE_RESTART_MS, type OrcadSelfUpdateStep } from './orcad-self-update'

// After startup work, and late enough for a boot-time network to be up.
const FIRST_CHECK_DELAY_MS = 30_000
const FAILED_CHECK_RETRY_MS = 15 * 60_000
// A timer can fire a moment early, and a look that early wouldn't count.
const HELD_INSTALL_RETRY_MS = QUIET_BEFORE_RESTART_MS + 1_000
const FAILED_INSTALL_RETRY_MS = 60 * 60_000

/** Checks shortly after startup and then on the desktop's schedule, and brings what it finds in once
 *  the server is quiet, until `signal` aborts. Never rejects. */
export async function runOrcadUpdateSchedule(options: {
  /** False when it got no answer. `keepFailure` leaves a failed update's reason for the client waiting on it. */
  check: (options: { keepFailure: boolean }) => Promise<boolean>
  checksEnabled: () => boolean
  hasUpdateDelay: () => boolean
  install: () => Promise<OrcadSelfUpdateStep>
  signal: AbortSignal
}): Promise<void> {
  let waitMs = FIRST_CHECK_DELAY_MS
  let keepFailure = true
  let checkAt = 0
  let answeredAt = -Infinity
  while (await waited(waitMs, options.signal)) {
    const intervalMs = options.hasUpdateDelay()
      ? AUTO_UPDATE_CHECK_INTERVAL_MS
      : AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS
    // A delay set since the last answer moves the next check later.
    checkAt = Math.max(checkAt, answeredAt + intervalMs)
    if (performance.now() >= checkAt) {
      const answered =
        !options.checksEnabled() || (await options.check({ keepFailure }).catch(() => false))
      keepFailure = false
      answeredAt = answered ? performance.now() : -Infinity
      checkAt = performance.now() + (answered ? intervalMs : FAILED_CHECK_RETRY_MS)
    }
    const step = await options.install().catch((error: unknown): OrcadSelfUpdateStep => {
      console.warn('[orcad] The automatic update stopped:', error)
      return 'failed'
    })
    const untilCheckMs = Math.max(0, checkAt - performance.now())
    waitMs =
      step === 'held'
        ? Math.min(HELD_INSTALL_RETRY_MS, untilCheckMs)
        : step === 'failed'
          ? Math.min(FAILED_INSTALL_RETRY_MS, untilCheckMs)
          : untilCheckMs
  }
}

function waited(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false)
      return
    }
    const stop = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve(true)
    }, ms)
    timer.unref()
    signal.addEventListener('abort', stop, { once: true })
  })
}
