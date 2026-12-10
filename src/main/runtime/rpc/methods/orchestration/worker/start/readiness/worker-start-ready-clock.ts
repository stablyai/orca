import { SETUP_WAIT_GATE_MAX_MS } from '../../../../../../../../shared/agent-launch/startup/setup-wait-output-gate'
import type { SetupEndWatch } from './worker-setup-end-watch'

const READY_DEADLINE_MS = 10 * 60_000

/** The longest a follow-up waits out a retained pane's agent working its own turn. */
export const RETAINED_TURN_WAIT_MAX_MS = 2 * 60 * 60_000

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

export function durationText(ms: number): string {
  return ms % 3_600_000 === 0 ? `${ms / 3_600_000} h` : `${Math.round(ms / 60_000)} min`
}

export type ReadyClock = {
  /** Aborts when the deadline passes, or when Setup fails. `extend` replaces it: read it afresh. */
  readonly expired: AbortSignal
  setupFailed: () => boolean
  /** The deadline; while Setup runs, the latest it could be. */
  readyBy: () => number
  /** Arms a fresh deadline from now, no later than `latest`, with a fresh `expired`. */
  extend: (latest: number) => void
  dispose: () => void
}

/** Runs from launch, or for a launch behind Setup from the moment its wrapper printed that Setup
 *  ended; until then only the wrapper's own 2-hour limit bounds it. */
export function readyClock(setupEnd: SetupEndWatch | null, launchedAt: number): ReadyClock {
  let expire = new AbortController()
  let deadline = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let failed = false
  const arm = (at: number): void => {
    deadline = at
    clearTimeout(timer)
    timer = setTimeout(() => expire.abort(), Math.max(0, at - Date.now()))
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
    setupFailed: () => failed,
    readyBy: () => deadline,
    extend: (latest) => {
      expire = new AbortController()
      arm(Math.min(Date.now() + workerStartReadyDeadlineMs(), latest))
    },
    dispose: () => {
      clearTimeout(timer)
      setupEnd?.dispose()
    }
  }
}
