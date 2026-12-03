import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { DEFAULT_PROCESS_TIMEOUT_MS } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { ORCAD_WINDOWS_JOB_PROCESS_WORKER_FILENAME } from '../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import type { WindowsJobInterpreters } from './windows-job-command'
import type { WindowsJobFailure } from './windows-piped-job-addon'

export type WindowsJobStop = 'cancel' | 'timeout' | 'output_limit'

export type WindowsJobProcessResult =
  | WindowsJobFailure
  | {
      kind: 'quiescent'
      proof: 'windows_job_empty'
      stop: WindowsJobStop | null
      result: ProcessResult
    }

export type WindowsJobRequest = {
  spec: Pick<
    ProcessSpec,
    | 'program'
    | 'args'
    | 'cwd'
    | 'env'
    | 'input'
    | 'maxOutputBytes'
    | 'captureStdoutAsBytes'
    | 'captureStderrAsBytes'
    | 'killOnOutputLimit'
    | 'windowsVerbatimArguments'
  >
  deadline: number | null
  cancel: Int32Array<SharedArrayBuffer>
  observeStderr: boolean
  outputCapture: 'head' | 'tail'
  interpreters: WindowsJobInterpreters
}

export type WindowsJobMessage =
  | { type: 'finishing' }
  | { type: 'stderr'; bytes: Uint8Array }
  | { type: 'done'; outcome: WindowsJobProcessResult }

const STOP_ACK_GRACE_MS = 10_000

export function runWindowsJobProcess(
  spec: ProcessSpec,
  outputCapture: 'head' | 'tail' = 'head'
): Promise<WindowsJobProcessResult> {
  const notStarted = (reason: string): Promise<WindowsJobProcessResult> =>
    Promise.resolve({ kind: 'not_started', reason })
  if (process.platform !== 'win32') {
    return notStarted('unsupported-platform')
  }
  if (spec.signal?.aborted) {
    return notStarted('cancel')
  }
  const { stdio } = spec
  const piped =
    stdio === undefined ||
    stdio === 'pipe' ||
    (Array.isArray(stdio) && stdio.length === 3 && stdio.every((entry) => entry === 'pipe'))
  if (
    !piped ||
    spec.detached ||
    spec.launch ||
    spec.serialization ||
    spec.terminationBarrier === 'wait-for-posix-group' ||
    typeof spec.terminationBarrier === 'object'
  ) {
    return notStarted('unsupported-process-spec')
  }
  const timeout = spec.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS
  const duration = timeout >= 1 && timeout <= 2_147_483_647 ? Math.trunc(timeout) : 1
  const request: WindowsJobRequest = {
    spec: {
      program: spec.program,
      args: spec.args,
      cwd: spec.cwd ?? process.cwd(),
      env: spec.env ?? process.env,
      input: spec.input,
      maxOutputBytes: spec.maxOutputBytes,
      captureStdoutAsBytes: spec.captureStdoutAsBytes,
      captureStderrAsBytes: spec.captureStderrAsBytes,
      killOnOutputLimit: spec.killOnOutputLimit,
      windowsVerbatimArguments: spec.windowsVerbatimArguments
    },
    deadline: spec.timeoutMs === null ? null : performance.now() + duration,
    cancel: new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)),
    observeStderr: spec.onStderr !== undefined,
    outputCapture,
    interpreters: { ambient: process.env.ComSpec, system: windowsSystem32Binary('cmd.exe') }
  }
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    ORCAD_WINDOWS_JOB_PROCESS_WORKER_FILENAME
  )
  let worker
  try {
    worker = spawnWorkerThread(entry, { name: 'orca-windows-job-process', workerData: request })
  } catch {
    return notStarted('process-worker-unavailable')
  }

  return new Promise((resolve) => {
    let settled = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const settle = (outcome: WindowsJobProcessResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(grace)
      spec.signal?.removeEventListener('abort', cancel)
      if (outcome.kind !== 'unknown') {
        try {
          spec.onChildTerminated?.()
        } catch {
          // Legacy notification has no bearing on the proof.
        }
      }
      resolve(outcome)
    }
    const loseProof = (reason: string): void => {
      Atomics.store(request.cancel, 0, 1)
      settle({ kind: 'unknown', reason })
      void worker.terminate().catch(() => {})
    }
    const expectStop = (): void => {
      grace ??= setTimeout(() => loseProof('process-worker-stop-ack-lost'), STOP_ACK_GRACE_MS)
    }
    const cancel = (): void => {
      Atomics.store(request.cancel, 0, 1)
      expectStop()
    }
    const timeoutTimer =
      request.deadline === null
        ? undefined
        : setTimeout(expectStop, Math.max(0, Math.ceil(request.deadline - performance.now())))
    spec.signal?.addEventListener('abort', cancel, { once: true })
    if (spec.signal?.aborted) {
      cancel()
    }
    worker.on('message', (message: WindowsJobMessage) => {
      if (settled) {
        return
      }
      if (message.type === 'finishing') {
        expectStop()
        return
      }
      if (message.type === 'stderr') {
        try {
          spec.onStderr?.(Buffer.from(message.bytes))
          worker.postMessage('stderr-consumed')
        } catch {
          loseProof('stderr-observer-failed')
        }
        return
      }
      const outcome = message.outcome
      if (outcome.kind === 'quiescent') {
        const { stdoutBytes, stderrBytes } = outcome.result
        if (stdoutBytes) {
          outcome.result.stdoutBytes = Buffer.from(stdoutBytes)
        }
        if (stderrBytes) {
          outcome.result.stderrBytes = Buffer.from(stderrBytes)
        }
      }
      settle(outcome)
    })
    worker.once('error', () => loseProof('process-worker-failed'))
    worker.once('exit', () =>
      settle({ kind: 'unknown', reason: 'process-worker-exited-without-proof' })
    )
  })
}
