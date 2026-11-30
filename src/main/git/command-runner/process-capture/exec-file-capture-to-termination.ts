import { runProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { resolveSelectedLocalCommand } from '../../../ipc/command-path/command-path-resolver'
import type { WslProcessGroupTermination } from './wsl-process-group-termination'
import { DEFAULT_GIT_MAX_BUFFER } from '../git-exec-options'
import { createAbortError } from './abort-error'
import {
  spawnWorkerReadyNow,
  whenSpawnWorkerReady
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { launchProcessSpecOnWorkerThread } from './process-spec-worker-launch'
import type { ExecFileCaptureOptions } from './exec-file-capture'

const GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS = 2_147_000_000

type ColdWorkerWaitOutcome = 'ready' | 'aborted' | 'timed-out'

function waitForColdSpawnWorker(
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined
): Promise<ColdWorkerWaitOutcome> {
  if (signal?.aborted) {
    return Promise.resolve('aborted')
  }
  return new Promise<ColdWorkerWaitOutcome>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: ColdWorkerWaitOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const onAbort = (): void => finish('aborted')
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => finish('timed-out'), Math.max(0, timeoutMs))
    }
    void whenSpawnWorkerReady().then(
      () => finish('ready'),
      () => finish('ready')
    )
  })
}

export async function execFileCaptureToTermination(
  command: string,
  args: string[],
  // Why: runProcess owns this child's streams; git-exec-file refuses onStderr with a barrier.
  options: Omit<ExecFileCaptureOptions, 'onStderr' | 'stdin'> & { stdin?: string | Uint8Array },
  termination?: WslProcessGroupTermination
): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> {
  // runProcess already reports spawn cost through spawnProcess.
  let program: string
  try {
    program = resolveSelectedLocalCommand(command, {
      env: options.env,
      cwd: typeof options.cwd === 'string' ? options.cwd : undefined
    })
  } catch (error) {
    options.onChildTerminated?.()
    throw error
  }
  if (options.canStart?.() === false) {
    options.onChildTerminated?.()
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
  // A worker loss during a stop could otherwise force the guest group twice, each a wsl.exe launch.
  let guestForce: Promise<boolean> | undefined
  const barrier = termination
    ? { ...termination, force: (child: ChildProcess) => (guestForce ??= termination.force(child)) }
    : (options.terminationBarrier ?? true)
  const lifetimeEndsOnLoss = options.workerLossEndsLifetime === true || !options.onChildTerminated
  let timeoutMs = options.timeout ?? GIT_TERMINATION_BARRIER_FALLBACK_TIMEOUT_MS
  // Stay off main when a caller opts in and the POSIX worker is cold (startup or after idle teardown).
  if (
    process.platform !== 'win32' &&
    options.spawnOnWorkerThread === true &&
    !termination &&
    (barrier === false || barrier === true) &&
    lifetimeEndsOnLoss &&
    !options.signal?.aborted &&
    !spawnWorkerReadyNow()
  ) {
    const callerTimeoutMs =
      options.timeout !== undefined && Number.isFinite(options.timeout) && options.timeout > 0
        ? options.timeout
        : undefined
    const deadlineAt = callerTimeoutMs === undefined ? undefined : Date.now() + callerTimeoutMs
    const waitOutcome = await waitForColdSpawnWorker(options.signal, callerTimeoutMs)
    if (waitOutcome === 'aborted' || options.signal?.aborted || options.canStart?.() === false) {
      reportTerminated()
      throw createAbortError()
    }
    const remainingTimeoutMs = deadlineAt === undefined ? undefined : deadlineAt - Date.now()
    if (
      waitOutcome === 'timed-out' ||
      (remainingTimeoutMs !== undefined && remainingTimeoutMs <= 0)
    ) {
      reportTerminated()
      options.onDeadlineKill?.()
      const emptyOutput = captureBytes ? Buffer.alloc(0) : ''
      const error = options.createTimeoutError?.() ?? new Error(`${command} timed out.`)
      throw Object.assign(error, {
        code: null,
        killed: true,
        signal: null,
        outputTruncated: false,
        stdout: emptyOutput,
        stderr: emptyOutput
      })
    }
    if (remainingTimeoutMs !== undefined) {
      timeoutMs = remainingTimeoutMs
    }
  }
  const pending = runProcess({
    program,
    args,
    cwd: typeof options.cwd === 'string' ? options.cwd : undefined,
    env: options.env,
    timeoutMs,
    maxOutputBytes: options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER,
    captureStdoutAsBytes: captureBytes,
    captureStderrAsBytes: captureBytes,
    signal: options.signal,
    terminationBarrier: barrier,
    onChildTerminated: reportTerminated,
    ...(options.spawnOnWorkerThread === false
      ? {}
      : {
          launch: (spec: ProcessSpec) =>
            launchProcessSpecOnWorkerThread(
              spec,
              options.onWorkerLost,
              reportTerminated,
              lifetimeEndsOnLoss
            )
        }),
    ...(options.stdin === undefined ? {} : { input: options.stdin })
  })
  const result = await pending
  const stdout = captureBytes ? (result.stdoutBytes ?? Buffer.alloc(0)) : result.stdout
  const stderrBytes = result.stderrBytes ?? Buffer.alloc(0)
  const stderr = captureBytes
    ? termination
      ? // Why: Latin-1 strips ASCII control markers without changing arbitrary bytes.
        Buffer.from(termination.stripControlOutput(stderrBytes.toString('latin1')), 'latin1')
      : stderrBytes
    : (termination?.stripControlOutput(result.stderr) ?? result.stderr)
  if (
    result.code === 0 &&
    !result.timedOut &&
    !result.outputTruncated &&
    !options.signal?.aborted
  ) {
    return { stdout, stderr }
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
          : result.outputTruncated
            ? // Reject clipped output: JSON/JSONL consumers could otherwise accept an incomplete result.
              `${command} produced more than ${options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER} bytes of output.`
            : cleanStderr.trim() || `${command} exited with ${result.code}.`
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
