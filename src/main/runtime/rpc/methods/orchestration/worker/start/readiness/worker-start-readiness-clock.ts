import { SETUP_WAIT_GATE_MAX_MS } from '../../../../../../../../shared/agent-launch/startup/setup-wait-output-gate'
import type { SetupEndWatch } from './worker-setup-end-watch'

const READY_DEADLINE_MS = 10 * 60_000

/** How long after launch (after Setup) an agent may take to become ready before its start fails. */
export function workerStartReadyDeadlineMs(): number {
  const override = Number(process.env.ORCA_WORKER_START_READY_DEADLINE_MS)
  return Number.isFinite(override) && override > 0 ? override : READY_DEADLINE_MS
}

/** Fresh deadlines a reused pane's agent still mid-turn may earn: two hours in all at the default. */
export const RETAINED_WORKING_EXTRA_DEADLINES = 11

/** A number of back-to-back deadlines, as a person reads it. */
export function deadlineText(deadlines = 1): string {
  const ms = deadlines * workerStartReadyDeadlineMs()
  if (ms % 3_600_000 === 0) {
    return `${ms / 3_600_000} h`
  }
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`
}

export type ReadyClock = {
  /** Aborts when the deadline passes, or when Setup fails. */
  expired: AbortSignal
  setupFailed: () => boolean
  /** The deadline; while Setup runs, the latest it could be. */
  readyBy: () => number
  dispose: () => void
}

/** Runs from launch, or for a launch behind Setup from the moment its wrapper printed that Setup
 *  ended; until then only the wrapper's own 2-hour limit bounds it. */
export function readyClock(setupEnd: SetupEndWatch | null, launchedAt: number): ReadyClock {
  const expire = new AbortController()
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
    expired: expire.signal,
    setupFailed: () => failed,
    readyBy: () => deadline,
    dispose: () => {
      clearTimeout(timer)
      setupEnd?.dispose()
    }
  }
}
