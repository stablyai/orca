import { runProcess } from '@orca/process-host'
import {
  DEFAULT_PROCESS_TIMEOUT_MS,
  type ProcessResult,
  type ProcessSpec
} from '@orca/process-host/process-spec'
import {
  spawnWorkerReadyNow,
  whenSpawnWorkerReady,
  type WorkerThreadChildProcessHost
} from '../../../worker-thread-child-process/worker-thread-child-process'
import {
  isSupportedPosixWorkerSpec,
  launchPlainProcessSpecOnPosixWorker
} from './process-spec-worker-launch'

function emptyStrictResult(spec: ProcessSpec, timedOut: boolean): ProcessResult {
  spec.onChildTerminated?.()
  spec.onTreeTerminationVerified?.()
  return { code: null, signal: null, stdout: '', stderr: '', timedOut }
}

export async function waitForSpawnWorkerReady(
  timeoutMs: number | null,
  signal?: AbortSignal,
  host?: WorkerThreadChildProcessHost
): Promise<'ready' | 'unavailable' | 'timed-out' | 'aborted'> {
  if (signal?.aborted) {
    return 'aborted'
  }
  if (spawnWorkerReadyNow(host)) {
    return 'ready'
  }
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: 'ready' | 'unavailable' | 'timed-out' | 'aborted'): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const onAbort = (): void => finish('aborted')
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== null) {
      timer = setTimeout(() => finish('timed-out'), Math.max(0, timeoutMs))
      timer.unref?.()
    }
    void whenSpawnWorkerReady(host).then(
      (ready) => finish(ready ? 'ready' : 'unavailable'),
      () => finish('unavailable')
    )
  })
}

/** Strict desktop probe runner: waits for the POSIX spawn worker within the command deadline and never falls back to spawning on main. */
export async function runProcessSpecOnPosixWorkerStrict(
  spec: ProcessSpec,
  outputCapture: 'head' | 'tail' = 'head'
): Promise<ProcessResult> {
  if (spec.signal?.aborted) {
    return emptyStrictResult(spec, false)
  }
  if (!isSupportedPosixWorkerSpec(spec)) {
    throw new Error('Unsupported process spec for strict POSIX worker launch')
  }
  const timeoutMs = spec.timeoutMs === undefined ? DEFAULT_PROCESS_TIMEOUT_MS : spec.timeoutMs
  const deadline = timeoutMs === null ? null : Date.now() + Math.max(0, timeoutMs)
  const readiness = await waitForSpawnWorkerReady(timeoutMs, spec.signal)
  if (readiness === 'aborted' || spec.signal?.aborted) {
    return emptyStrictResult(spec, false)
  }
  if (readiness === 'timed-out') {
    return emptyStrictResult(spec, true)
  }
  if (readiness === 'unavailable') {
    throw new Error('Child process worker is unavailable for strict launch')
  }
  const remaining = deadline === null ? null : deadline - Date.now()
  if (remaining !== null && remaining <= 0) {
    return emptyStrictResult(spec, true)
  }
  return runProcess(
    {
      ...spec,
      timeoutMs: remaining,
      launch: (launchSpec, capture = outputCapture) => {
        const launched = launchPlainProcessSpecOnPosixWorker(launchSpec, capture)
        if (!launched) {
          throw new Error('Child process worker is unavailable for strict launch')
        }
        return launched
      }
    },
    outputCapture
  )
}
