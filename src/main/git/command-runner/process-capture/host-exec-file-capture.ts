import { fileURLToPath } from 'node:url'
import { recordSubprocessSpawn } from '../../../diagnostics/main-thread-churn-probe'
import { execProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import { toWorkerChildError } from '../../../worker-thread-child-process/worker-thread-child-stdin'
import { DEFAULT_GIT_MAX_BUFFER } from '../git-exec-options'
import { createAbortError } from './abort-error'
import type { ExecFileCaptureOptions } from './exec-file-capture-options'

function decodeOutput(value: string | Uint8Array): string | Buffer {
  return value instanceof Uint8Array
    ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    : value
}

function normalizeCaptureEncoding(
  encoding: ExecFileCaptureOptions['encoding'] | null | undefined,
  captureBytes = false
): 'buffer' | BufferEncoding {
  const requested = captureBytes || encoding === null ? 'buffer' : (encoding ?? 'utf8')
  const normalized = requested.toLowerCase() === 'utf-8' ? 'utf8' : requested
  if (normalized === 'buffer') {
    return 'buffer'
  }
  if (!Buffer.isEncoding(normalized)) {
    throw new TypeError(`Unsupported output encoding: ${requested}`)
  }
  return normalized
}

function toCwdString(cwd: string | URL | undefined): string | undefined {
  return typeof cwd === 'string' ? cwd : cwd ? fileURLToPath(cwd) : undefined
}

/** Single-RPC buffered capture via the child-process utility host for execFileCapture. */
export async function execFileCaptureOnHost(
  command: string,
  args: string[],
  options: ExecFileCaptureOptions,
  ownedPosixGroup: boolean,
  deadline: number | null,
  reportChildTerminated: () => void
): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> {
  if (options.canStart?.() === false) {
    reportChildTerminated()
    throw createAbortError()
  }
  const timeoutMs =
    deadline !== null ? Math.max(1, Math.ceil(deadline - performance.now())) : undefined
  const encoding = normalizeCaptureEncoding(options.encoding)
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER
  const errorCommand = process.platform !== 'darwin' ? [command, ...args].join(' ') : undefined
  const spawnStartedAt = performance.now()
  const result = await execProcessOnWorkerThread(
    {
      program: command,
      args,
      cwd: toCwdString(options.cwd),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.env === undefined && options.envPreset ? { envPreset: options.envPreset } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      encoding,
      maxBuffer,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(ownedPosixGroup ? { ownedPosixGroup: true } : {})
    },
    {
      signal: options.signal,
      onChildTerminated: reportChildTerminated,
      onWorkerLost: options.onWorkerLost,
      workerLossEndsLifetime: options.workerLossEndsLifetime === true || !options.onChildTerminated
    }
  )
  recordSubprocessSpawn(command, args, performance.now() - spawnStartedAt)
  const stdout = decodeOutput(result.stdout)
  const stderr = decodeOutput(result.stderr)
  if (result.error) {
    throw Object.assign(toWorkerChildError(result.error), { stdout, stderr })
  }
  if (result.aborted || options.signal?.aborted) {
    throw Object.assign(createAbortError(), { stdout, stderr })
  }
  if (result.timedOut) {
    options.onDeadlineKill?.()
    throw Object.assign(options.createTimeoutError?.() ?? new Error(`${command} timed out.`), {
      stdout,
      stderr
    })
  }
  if (result.outputTruncated) {
    throw Object.assign(new Error(`${command} output exceeded maxBuffer`), {
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      killed: true,
      stdout,
      stderr
    })
  }
  if (result.code === 0) {
    return { stdout, stderr }
  }
  const stderrText = typeof stderr === 'string' ? stderr : stderr.toString('utf8')
  throw Object.assign(
    new Error(
      errorCommand
        ? `Command failed: ${errorCommand}\n${stderrText}`
        : stderrText.trim() || `${command} exited with ${result.code}`
    ),
    {
      code: result.code,
      signal: result.signal,
      killed: result.signal !== null,
      ...(errorCommand ? { cmd: errorCommand } : {}),
      stdout,
      stderr
    }
  )
}

/** Single-RPC buffered capture with termination barrier via the child-process utility host. */
export async function execFileCaptureToTerminationOnHost(
  command: string,
  program: string,
  args: string[],
  options: Omit<ExecFileCaptureOptions, 'onStderr' | 'stdin'> & { stdin?: string | Uint8Array },
  fallbackTimeoutMs: number,
  reportTerminated: () => void
): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> {
  if (options.signal?.aborted) {
    reportTerminated()
    throw createAbortError()
  }
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER
  const encoding = normalizeCaptureEncoding(options.encoding, options.encoding === 'buffer')
  const result = await execProcessOnWorkerThread(
    {
      program,
      args,
      cwd: toCwdString(options.cwd),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.env === undefined && options.envPreset ? { envPreset: options.envPreset } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      encoding,
      maxBuffer,
      timeoutMs: options.timeout ?? fallbackTimeoutMs,
      terminationBarrier: options.terminationBarrier !== false
    },
    {
      signal: options.signal,
      onChildTerminated: reportTerminated,
      onWorkerLost: options.onWorkerLost,
      workerLossEndsLifetime: options.workerLossEndsLifetime === true || !options.onChildTerminated
    }
  )
  const stdout = decodeOutput(result.stdout)
  const stderr = decodeOutput(result.stderr)
  if (result.error) {
    throw Object.assign(toWorkerChildError(result.error), {
      stdout,
      stderr,
      outputTruncated: result.outputTruncated
    })
  }
  if (
    result.code === 0 &&
    !result.timedOut &&
    !result.outputTruncated &&
    !result.aborted &&
    !options.signal?.aborted
  ) {
    return { stdout, stderr }
  }
  if (result.timedOut && !options.signal?.aborted) {
    options.onDeadlineKill?.()
  }
  const cleanStderr = typeof stderr === 'string' ? stderr : stderr.toString('utf8')
  const aborted = result.aborted === true || options.signal?.aborted === true
  const error = result.timedOut
    ? (options.createTimeoutError?.() ?? new Error(`${command} timed out.`))
    : new Error(
        aborted
          ? 'The operation was aborted.'
          : result.outputTruncated
            ? `${command} produced more than ${maxBuffer} bytes of output.`
            : cleanStderr.trim() || `${command} exited with ${result.code}.`
      )
  if (aborted) {
    error.name = 'AbortError'
  }
  throw Object.assign(error, {
    code: result.code,
    killed: result.timedOut || result.signal !== null || aborted,
    signal: result.signal,
    outputTruncated: result.outputTruncated,
    stdout,
    stderr
  })
}
