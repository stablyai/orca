import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { ChildProcess, ExecFileOptions } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { boundChildOutputAfterExit } from '#shared/process-streams/bounded-child-output-drain'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { hasLocalCommandSelection } from '../../../command-path/command-path-resolver'
import {
  isWorkerChildStdinWriteError,
  spawnProcessOnWorkerThread,
  spawnWorkerReadyNow,
  whenSpawnWorkerReady,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { applyGitEnvRecipe, type GitEnvRecipe } from '../git-environment/git-process-env'

export type ExecFileCaptureOptions = Omit<ExecFileOptions, 'timeout'> &
  ExitDrainOptions & {
    timeout?: number
    stdin?: string
    terminationBarrier?: boolean | 'wait-for-posix-group'
    /** Normal close or proven termination; mutation fences wait for this. */
    onChildTerminated?: () => void
    /** The child's worker died before its end was proven: capacity such as Git admission may return, fences may not. */
    onWorkerLost?: () => void
    /** The caller holds no mutation fence, so a lost worker ends the child's lifetime without proof (implied without onChildTerminated). */
    workerLossEndsLifetime?: boolean
    admissionTier?: GitAdmissionTier
    createTimeoutError?: () => Error
    /** Called once when the deadline — not an abort — is what ended the process. */
    onDeadlineKill?: () => void
    onStderr?: (chunk: string) => void
    /** False keeps a Windows launch on main; true waits for a cold worker instead of spawning on main meanwhile. */
    spawnOnWorkerThread?: boolean
    /** Native Git only: launch an owned group and retain it after abnormal stop until proof. */
    ownedPosixGroup?: boolean
    /** Wait between SIGTERM and SIGKILL when stopping the owned group. */
    terminationGraceMs?: number
    /** Rechecked synchronously at the spawn call, after any async executable resolution (so it keeps POSIX launches on main). */
    canStart?: () => boolean
    canDispatch?: () => boolean
    /** Applied on the worker's live SHARE_ENV process.env when `env` is omitted; resolved on main only on fallback. */
    gitEnvRecipe?: GitEnvRecipe
  }

type ExitDrainOptions = { boundOutputAfterExit?: boolean }

type CaptureOptions = {
  cwd?: string | URL
  env?: NodeJS.ProcessEnv
  gitEnvRecipe?: GitEnvRecipe
  encoding?: string | null
  maxBuffer: number
  ownedPosixGroup?: boolean
  terminationGraceMs?: number
  errorCommand?: string
  onOverflow?: (error: Error) => void
  onError?: (error: Error) => void
  onCapture?: (read: () => { stdout: string | Buffer; stderr: string | Buffer }) => void
}
type CaptureCallback = (
  error: Error | null,
  stdout: string | Buffer,
  stderr: string | Buffer
) => void

/** Process creation blocks its calling loop (fork/exec; CreateProcessW for seconds under endpoint security, #11161, #27362).
 * On POSIX, main keeps what only its launch does: canStart rechecked at creation, and a probed CLI selection run under its own name. */
export async function capturesOnWorker(
  command: string,
  options: { canStart?: () => boolean; spawnOnWorkerThread?: boolean }
): Promise<boolean> {
  if (process.platform === 'win32') {
    return options.spawnOnWorkerThread !== false && whenSpawnWorkerReady()
  }
  if (options.canStart || hasLocalCommandSelection(command)) {
    return false
  }
  if (process.platform === 'darwin') {
    return options.spawnOnWorkerThread !== false && whenSpawnWorkerReady()
  }
  // A booting worker would delay this result, so main spawns meanwhile unless the caller must stay off main.
  return options.spawnOnWorkerThread === true ? whenSpawnWorkerReady() : spawnWorkerReadyNow()
}

export function observeCapturedOutput(
  child: ChildProcess | WorkerThreadChildProcess,
  { boundOutputAfterExit, onStderr }: ExitDrainOptions & { onStderr?: (chunk: string) => void }
): void {
  if (
    process.platform === 'win32' &&
    boundOutputAfterExit &&
    !(child instanceof WorkerThreadChildProcess)
  ) {
    boundChildOutputAfterExit(child)
  }
  if (!onStderr) {
    return
  }
  // This listener observes the same stream the capture owns.
  const onData = (chunk: string | Buffer): void => {
    try {
      onStderr(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
    } catch (error) {
      // Detach throwing observers so stream callbacks cannot crash main.
      child.stderr?.off('data', onData)
      console.warn('git stderr observer failed; detaching it', error)
    }
  }
  child.stderr?.on('data', onData)
}

export function resolveCaptureEnv(
  useWorker: boolean,
  options: { env?: NodeJS.ProcessEnv; gitEnvRecipe?: GitEnvRecipe }
): { env?: NodeJS.ProcessEnv; gitEnvRecipe?: GitEnvRecipe } {
  if (useWorker) {
    return {
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.gitEnvRecipe ? { gitEnvRecipe: options.gitEnvRecipe } : {})
    }
  }
  const env =
    options.env !== undefined
      ? options.env
      : options.gitEnvRecipe
        ? applyGitEnvRecipe(options.gitEnvRecipe)
        : undefined
  return env !== undefined ? { env } : {}
}

/** Capture a worker-owned child; the caller still owns deadlines and aborts. */
export function workerExecFile(
  command: string,
  args: string[],
  options: CaptureOptions,
  callback: CaptureCallback,
  boundOutputAfterExit?: boolean
): WorkerThreadChildProcess {
  return spawnedExecFile(command, options, callback, () =>
    spawnProcessOnWorkerThread({
      program: command,
      args,
      cwd: options.cwd instanceof URL ? fileURLToPath(options.cwd) : options.cwd,
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.gitEnvRecipe ? { gitEnvRecipe: options.gitEnvRecipe } : {}),
      ...(process.platform === 'win32' && boundOutputAfterExit
        ? { boundOutputAfterExit: true as const }
        : {}),
      ...(options.ownedPosixGroup
        ? { terminationBarrier: true as const, terminationGraceMs: options.terminationGraceMs }
        : {})
    })
  )
}

/** Capture either host's real child using the same byte limits and completion contract. */
export function spawnedExecFile<T extends ChildProcess | WorkerThreadChildProcess>(
  command: string,
  options: CaptureOptions,
  callback: CaptureCallback,
  launch: () => T
): T {
  const requested = options.encoding === null ? 'buffer' : (options.encoding ?? 'utf8')
  // Git asks for 'utf-8'; one spelling lets a failure reuse its decoded stderr.
  const encoding = requested.toLowerCase() === 'utf-8' ? 'utf8' : requested
  if (encoding !== 'buffer' && !Buffer.isEncoding(encoding)) {
    throw new TypeError(`Unsupported output encoding: ${encoding}`)
  }
  const child = launch()
  const stdout = createOutputSink(options.maxBuffer)
  const stderr = createOutputSink(options.maxBuffer)
  const decode = (bytes: Buffer): string | Buffer =>
    encoding === 'buffer' ? bytes : bytes.toString(encoding)
  const read = (): { stdout: string | Buffer; stderr: string | Buffer } => ({
    stdout: decode(stdout.buffer()),
    stderr: decode(stderr.buffer())
  })
  options.onCapture?.(read)
  let completed = false
  let overflowError: Error | null = null
  const finish = (error: Error | null, captured?: ReturnType<typeof read>): void => {
    if (completed) {
      return
    }
    completed = true
    // Output after completion has no reader; keep it on the worker while cleanup runs.
    if (child instanceof WorkerThreadChildProcess) {
      child.discardOutput()
    }
    const output = captured ?? read()
    callback(error, output.stdout, output.stderr)
  }
  const collect = (sink: typeof stdout, chunk: Buffer): void => {
    if (completed) {
      return
    }
    sink.write(chunk)
    if (sink.truncated() && !overflowError) {
      overflowError = Object.assign(new Error(`${command} output exceeded maxBuffer`), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        killed: true
      })
      if (options.onOverflow) {
        const output = read()
        Object.assign(overflowError, output)
        options.onOverflow(overflowError)
        finish(overflowError, output)
      } else {
        child.kill()
      }
    }
  }
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  child.stdout?.on('data', (chunk: Buffer) => collect(stdout, chunk))
  child.stderr?.on('data', (chunk: Buffer) => collect(stderr, chunk))
  child.on('error', (error: Error) => {
    if (child instanceof WorkerThreadChildProcess && isWorkerChildStdinWriteError(error)) {
      return
    }
    options.onError?.(error)
    finish(error)
  })
  child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
    if (completed) {
      return
    }
    if (overflowError || code === 0) {
      finish(overflowError)
      return
    }
    // Assemble stderr once; the failure message and the callback share it.
    const stderrBytes = stderr.buffer()
    const stderrText = stderrBytes.toString('utf8')
    const output = {
      stdout: decode(stdout.buffer()),
      stderr: encoding === 'utf8' ? stderrText : decode(stderrBytes)
    }
    finish(
      Object.assign(
        new Error(
          options.errorCommand
            ? `Command failed: ${options.errorCommand}\n${stderrText}`
            : stderrText.trim() || `${command} exited with ${code ?? signal ?? 'unknown'}`
        ),
        {
          code,
          signal,
          killed: signal !== null,
          ...(options.errorCommand ? { cmd: options.errorCommand } : {})
        }
      ),
      output
    )
  })
  return child
}
