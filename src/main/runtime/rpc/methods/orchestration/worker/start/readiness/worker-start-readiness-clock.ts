import { SETUP_WAIT_GATE_MAX_MS } from '../../../../../../../../shared/agent-launch/startup/setup-wait-output-gate'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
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
  /** Aborts when the current deadline window passes, or when Setup fails. */
  expired: () => AbortSignal
  setupFailed: () => boolean
  /** Extends the deadline window with a fresh abort signal for a still-working retained terminal. */
  extend: (durationMs: number) => void
  /** The deadline; while Setup runs, the latest it could be. */
  readyBy: () => number
  dispose: () => void
}

/** Runs from launch, or for a launch behind Setup from the moment its wrapper printed that Setup
 *  ended; until then only the wrapper's own 2-hour limit bounds it. */
export function createReadyClock(setupEnd: SetupEndWatch | null, launchedAt: number): ReadyClock {
  let expire = new AbortController()
  let deadline = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let failed = false
  let disposed = false
  const arm = (at: number): void => {
    if (disposed) {
      return
    }
    deadline = at
    clearTimeout(timer)
    const controller = expire
    timer = setTimeout(() => controller.abort(), Math.max(0, at - Date.now()))
  }
  if (!setupEnd) {
    arm(launchedAt + workerStartReadyDeadlineMs())
  } else {
    arm(Date.now() + SETUP_WAIT_GATE_MAX_MS + workerStartReadyDeadlineMs())
    setupEnd.onEnd((end) => {
      if (disposed) {
        return
      }
      if (end.failed) {
        failed = true
        expire.abort()
      } else {
        arm(end.at + workerStartReadyDeadlineMs())
      }
    })
  }
  return {
    expired: () => expire.signal,
    setupFailed: () => failed,
    extend: (durationMs: number) => {
      if (disposed || failed) {
        return
      }
      expire = new AbortController()
      arm(Date.now() + durationMs)
    },
    readyBy: () => deadline,
    dispose: () => {
      disposed = true
      clearTimeout(timer)
      setupEnd?.dispose()
    }
  }
}

/** Resolves on the pane's next output, its exit or an abort, whichever is first. */
export function nextTerminalOutput(
  runtime: Pick<OrcaRuntimeService, 'subscribeToTerminalData' | 'waitForTerminal'>,
  handle: string,
  ptyId: string | null,
  signal: AbortSignal
): Promise<void> {
  const stop = new AbortController()
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const unsubscribe = ptyId ? runtime.subscribeToTerminalData(ptyId, () => resolve()) : () => {}
    signal.addEventListener('abort', () => resolve(), { once: true, signal: stop.signal })
    runtime.waitForTerminal(handle, { condition: 'exit', signal: stop.signal }).then(
      () => resolve(),
      () => resolve()
    )
    stop.signal.addEventListener('abort', () => unsubscribe())
  }).finally(() => stop.abort())
}
