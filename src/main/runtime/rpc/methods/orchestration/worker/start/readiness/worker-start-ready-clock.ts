import { SETUP_WAIT_GATE_MAX_MS } from '#shared/agent-launch/startup/setup-wait-output-gate'
import { awakeNow } from '../../../../../../../power/awake-clock'
import { setAwakeTimeout } from '../../../../../../../power/awake-deadline'
import type { SetupEndWatch } from './worker-setup-end-watch'

const READY_DEADLINE_MS = 10 * 60_000

/** How long after launch (after Setup) an agent may take to become ready before its start fails. */
export function workerStartReadyDeadlineMs(): number {
  const override = Number(process.env.ORCA_WORKER_START_READY_DEADLINE_MS)
  return Number.isFinite(override) && override > 0 ? override : READY_DEADLINE_MS
}

/** The deadline as a person reads it. */
export function deadlineText(): string {
  const ms = workerStartReadyDeadlineMs()
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`
}

export type ReadyClock = {
  /** Aborts when the deadline passes, or when Setup fails. `restart` replaces it. */
  readonly expired: AbortSignal
  /** Counts a whole deadline again from now. */
  restart: () => void
  setupFailed: () => boolean
  /** The deadline; while Setup runs, the latest it could be. */
  readyBy: () => number
  dispose: () => void
}

/** Runs from launch, or for a launch behind Setup from the moment its wrapper printed that Setup
 *  ended; until then only the wrapper's own 2-hour limit bounds it. */
export function readyClock(setupEnd: SetupEndWatch | null, launchedAt: number): ReadyClock {
  let expire = new AbortController()
  let awakeDeadline = 0
  let cancel = (): void => {}
  let failed = false
  const arm = (at: number): void => {
    const left = Math.max(0, at - Date.now())
    awakeDeadline = awakeNow() + left
    cancel()
    cancel = setAwakeTimeout(() => expire.abort(), left)
  }
  if (!setupEnd) {
    arm(launchedAt + workerStartReadyDeadlineMs())
  } else {
    arm(Date.now() + SETUP_WAIT_GATE_MAX_MS + workerStartReadyDeadlineMs())
    setupEnd.onEnd((end) => {
      if (end.failed) {
        failed = true
        expire.abort()
      } else {
        arm(end.at + workerStartReadyDeadlineMs())
      }
    })
  }
  return {
    get expired() {
      return expire.signal
    },
    restart: () => {
      expire = new AbortController()
      arm(Date.now() + workerStartReadyDeadlineMs())
    },
    setupFailed: () => failed,
    readyBy: () => Math.round(Date.now() + awakeDeadline - awakeNow()),
    dispose: () => {
      cancel()
      setupEnd?.dispose()
    }
  }
}
