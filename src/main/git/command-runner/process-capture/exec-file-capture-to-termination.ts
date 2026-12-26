import { runProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { resolveSelectedLocalCommand } from '../../../command-path/command-path-resolver'
import type { WslProcessGroupTermination } from './wsl-process-group-termination'
import { DEFAULT_GIT_MAX_BUFFER } from '../git-exec-options'
import { applyGitEnvRecipe } from '../git-environment/git-process-env'
import { createAbortError } from './abort-error'
import { childProcessHelperActive } from '../../../worker-thread-child-process/child-process-helper'
import {
  spawnWorkerReadyNow,
  whenSpawnWorkerReady,
  workerDisabled,
  WorkerThreadChildProcessHost
} from '../../../worker-thread-child-process/worker-thread-child-process'
import {
  launchPlainProcessSpecOnPosixWorker,
  launchProcessSpecOnWindowsWorker
} from './process-spec-worker-launch'
import type { ExecFileCaptureOptions } from './exec-file-capture'

const GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS = 2_147_000_000
// gh and glab stay off Git's launch thread so a held start on one cannot block the other.
let darwinWorkerHost: WorkerThreadChildProcessHost | null = null

function waitForHostReady(
  host: WorkerThreadChildProcessHost,
  timeoutMs: number | null,
  signal?: AbortSignal
): Promise<'ready' | 'unavailable' | 'timed-out' | 'aborted'> {
  if (signal?.aborted) {
    return Promise.resolve('aborted')
  }
  if (spawnWorkerReadyNow(host)) {
    return Promise.resolve('ready')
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

async function prepareDarwinWorkerLaunch(
  options: {
    canStart?: () => boolean
    canDispatch?: () => boolean
    onChildTerminated?: () => void
    workerLossEndsLifetime?: boolean
    onTreeTerminationVerified?: () => void
    spawnOnWorkerThread?: boolean
    signal?: AbortSignal
  },
  barrier: unknown,
  timeoutMs: number | null,
  reportTerminated: () => void,
  reportTreeVerified: () => void
): Promise<{
  host?: WorkerThreadChildProcessHost
  timeoutMs: number | null
  earlyResult?: ProcessResult
}> {
  const offMain =
    process.platform === 'darwin' &&
    options.spawnOnWorkerThread !== false &&
    typeof barrier === 'boolean' &&
    !options.canStart &&
    !options.canDispatch &&
    (!options.onChildTerminated || options.workerLossEndsLifetime === true) &&
    !options.onTreeTerminationVerified &&
    !workerDisabled()
  if (!offMain) {
    return { timeoutMs }
  }
  const host = (darwinWorkerHost ??= new WorkerThreadChildProcessHost())
  const waitStartedAt = performance.now()
  const readiness = await waitForHostReady(host, timeoutMs, options.signal)
  if (readiness === 'aborted' || options.signal?.aborted) {
    reportTerminated()
    reportTreeVerified()
    return {
      host,
      timeoutMs,
      earlyResult: { code: null, signal: null, stdout: '', stderr: '', timedOut: false }
    }
  }
  if (readiness === 'timed-out') {
    reportTerminated()
    reportTreeVerified()
    return {
      host,
      timeoutMs,
      earlyResult: { code: null, signal: null, stdout: '', stderr: '', timedOut: true }
    }
  }
  if (timeoutMs !== null) {
    const remaining = timeoutMs - (performance.now() - waitStartedAt)
    if (remaining <= 0) {
      reportTerminated()
      reportTreeVerified()
      return {
        host,
        timeoutMs: 0,
        earlyResult: { code: null, signal: null, stdout: '', stderr: '', timedOut: true }
      }
    }
    return { host, timeoutMs: remaining }
  }
  return { host, timeoutMs }
}

function launchPosixCaptureWorker(
  spec: ProcessSpec,
  captureMode: 'head' | 'tail',
  darwinHost: WorkerThreadChildProcessHost | undefined,
  unfenced: boolean,
  reportTerminated: () => void,
  onWorkerLost: (() => void) | undefined
) {
  if (darwinHost) {
    return launchPlainProcessSpecOnPosixWorker(
      { ...spec, onChildTerminated: undefined },
      captureMode,
      darwinHost,
      reportTerminated,
      onWorkerLost
    )
  }
  if (unfenced && childProcessHelperActive()) {
    return launchPlainProcessSpecOnPosixWorker(
      { ...spec, onChildTerminated: undefined },
      captureMode
    )
  }
  return null
}

export async function execFileCaptureToTermination(
  command: string,
  args: string[],
  // Why: runProcess owns this child's streams; git-exec-file refuses onStderr with a barrier.
  options: Omit<ExecFileCaptureOptions, 'onStderr' | 'stdin' | 'timeout'> & {
    timeout?: number | null
    stdin?: string | Uint8Array
    allowTruncatedOutput?: boolean
    onTreeTerminationVerified?: () => void
  },
  termination?: WslProcessGroupTermination
): Promise<{ stdout: string | Buffer; stderr: string | Buffer; stdoutTruncated: boolean }> {
  // runProcess already reports spawn cost through spawnProcess.
  const env =
    options.env !== undefined
      ? options.env
      : options.gitEnvRecipe
        ? applyGitEnvRecipe(options.gitEnvRecipe)
        : undefined
  let program: string
  try {
    program = await resolveSelectedLocalCommand(command, {
      env,
      cwd: typeof options.cwd === 'string' ? options.cwd : undefined
    })
  } catch (error) {
    options.onChildTerminated?.()
    options.onTreeTerminationVerified?.()
    throw error
  }
  if (options.canStart?.() === false || options.canDispatch?.() === false) {
    options.onChildTerminated?.()
    options.onTreeTerminationVerified?.()
    throw createAbortError()
  }
  const captureBytes = options.encoding === 'buffer'
  // runProcess and a lost worker's tree kill can both report; callers hear it once.
  let terminated = false
  const reportTerminated = (): void => {
    if (!terminated) {
      terminated = true
      options.onChildTerminated?.()
    }
  }
  let treeVerified = false
  const reportTreeVerified = (): void => {
    if (!treeVerified) {
      treeVerified = true
      options.onTreeTerminationVerified?.()
    }
  }
  // A worker loss during a stop could otherwise force the guest group twice, each a wsl.exe launch.
  let guestForce: Promise<boolean> | undefined
  const barrier = termination
    ? { ...termination, force: (child: ChildProcess) => (guestForce ??= termination.force(child)) }
    : (options.terminationBarrier ?? true)
  const outputCapture = options.allowTruncatedOutput ? 'tail' : 'head'
  // A caller that fences on this child's start or end needs main's own launch to prove it.
  const unfenced =
    !options.canStart &&
    !options.canDispatch &&
    !options.onChildTerminated &&
    !options.onTreeTerminationVerified
  const prepared = await prepareDarwinWorkerLaunch(
    options,
    barrier,
    options.timeout === null
      ? null
      : (options.timeout ?? GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS),
    reportTerminated,
    reportTreeVerified
  )
  const result =
    prepared.earlyResult ??
    (await runProcess(
      {
        program,
        args,
        cwd: typeof options.cwd === 'string' ? options.cwd : undefined,
        env,
        timeoutMs: prepared.timeoutMs,
        maxOutputBytes: options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER,
        captureStdoutAsBytes: captureBytes,
        captureStderrAsBytes: captureBytes,
        signal: options.signal,
        terminationBarrier: barrier,
        onChildTerminated: reportTerminated,
        onTreeTerminationVerified: reportTreeVerified,
        ...(options.spawnOnWorkerThread === false
          ? {}
          : {
              launch: (spec: ProcessSpec, captureMode?: 'head' | 'tail') =>
                launchProcessSpecOnWindowsWorker(
                  spec,
                  options.onWorkerLost,
                  reportTerminated,
                  options.workerLossEndsLifetime === true || !options.onChildTerminated,
                  captureMode ?? outputCapture
                ) ??
                launchPosixCaptureWorker(
                  spec,
                  captureMode ?? outputCapture,
                  prepared.host,
                  unfenced,
                  reportTerminated,
                  options.onWorkerLost
                )
            }),
        ...(options.stdin === undefined ? {} : { input: options.stdin })
      },
      outputCapture
    ))
  const stdout = captureBytes ? (result.stdoutBytes ?? Buffer.alloc(0)) : result.stdout
  const stderrBytes = result.stderrBytes ?? Buffer.alloc(0)
  const stderr = captureBytes
    ? termination
      ? // Why: Latin-1 strips ASCII control markers without changing arbitrary bytes.
        Buffer.from(termination.stripControlOutput(stderrBytes.toString('latin1')), 'latin1')
      : stderrBytes
    : (termination?.stripControlOutput(result.stderr) ?? result.stderr)
  const truncatedError = result.outputTruncated === true && !options.allowTruncatedOutput
  if (result.code === 0 && !result.timedOut && !truncatedError && !options.signal?.aborted) {
    return { stdout, stderr, stdoutTruncated: result.stdoutTruncated === true }
  }
  if (result.timedOut && !options.signal?.aborted) {
    options.onDeadlineKill?.()
  }
  const cleanStderr = typeof stderr === 'string' ? stderr : stderr.toString('utf8')
  const error = result.timedOut
    ? (options.createTimeoutError?.() ?? new Error(`${command} timed out.`))
    : new Error(
        options.signal?.aborted
          ? 'The operation was aborted.'
          : truncatedError
            ? // Reject clipped output: JSON/JSONL consumers could otherwise accept an incomplete result.
              `${command} produced more than ${options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER} bytes of output.`
            : cleanStderr.trim() ||
              `${command} exited with ${result.code ?? result.signal ?? 'unknown'}.`
      )
  if (options.signal?.aborted) {
    error.name = 'AbortError'
  }
  throw Object.assign(error, {
    code: result.code,
    killed: result.timedOut || result.signal !== null || options.signal?.aborted === true,
    signal: result.signal,
    outputTruncated: result.outputTruncated,
    stdout,
    stderr
  })
}
