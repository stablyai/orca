import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type {
  RemoteCommandChannel,
  RemoteInstallTransport
} from '../../managed-server/install/remote-install-transport'
import { createSshOperationAbortError, type SshExecOptions } from '../connection/ssh-exec-options'
import {
  REMOTE_COMMAND_DECODER_UNAVAILABLE,
  REMOTE_COMMAND_DECODER_UNAVAILABLE_EXIT,
  REMOTE_COMMAND_STDIN_INCOMPLETE,
  REMOTE_COMMAND_STDIN_INCOMPLETE_EXIT
} from './ssh-posix-command-wrapper'
import {
  redactRelayInstallMarkerError,
  redactRelayInstallMarkerTokens
} from '../../managed-server/install/remote-install-marker'
import type { SystemSshCommandChannel } from '../system-transport/system-ssh-command'
import { buildPosixStdoutFence } from '#shared/shell/launch/posix-stdout-fence'
import { lacksCommandDecoder, rememberLacksCommandDecoder } from './remote-command-decoder-memory'

const EXEC_TIMEOUT_MS = 30_000
// A read lost in a reused shell is asked again with its full limit, so this may be short.
const REUSED_SHELL_READ_TIMEOUT_MS = 15_000
const COMMAND_CLOSE_GRACE_MS = 5_000
const MAX_EXEC_OUTPUT_CHARS = 1024 * 1024

type ExecCommandOptions = SshExecOptions & {
  timeoutMs?: number
  /** Changes nothing on the host: asked once more in a process of its own if a reused shell hangs. */
  readOnly?: boolean
  // Log stderr separately: zero-exit probes can need diagnostics, but mixing them into stdout could match probe tokens or OpenSSH noise.
  onStderr?: (stderr: string) => void
  /** Streamed into the command's stdin, then EOF. A read error terminates the command. */
  stdin?: Readable
}

type SshCommandTerminationError = Error & {
  sshChannelCloseConfirmed: boolean
}

// Use typed timeout identity so unanswered probes cannot be mistaken for host refusal.
export const SSH_EXEC_TIMEOUT_CODE = 'SSH_EXEC_TIMEOUT'

export function isSshExecTimeout(error: unknown): boolean {
  return (
    error instanceof Error && (error as Partial<{ code: string }>).code === SSH_EXEC_TIMEOUT_CODE
  )
}

export type ExecHang = {
  where: 'reused_shell' | 'own_process' | 'both'
  /** How long after its limit the timer fired: large only when the PC slept or Orca was frozen. */
  lateMs: number
}

/** A time limit that fired this late was slept through: it says nothing about the host. */
export const EXEC_SLEPT_LATE_MS = 5_000

const execHangs = new WeakMap<object, ExecHang>()

export function execHangOf(error: object): ExecHang | undefined {
  return execHangs.get(error)
}

export function isUnconfirmedSshCommandTermination(
  error: unknown
): error is SshCommandTerminationError {
  return (
    error instanceof Error &&
    (error as Partial<SshCommandTerminationError>).sshChannelCloseConfirmed === false
  )
}

/** stdout excludes quoted command text so classifiers see host output only. */
export type SshCommandExitError = Error & {
  exitCode: number
  stdout: string
  stderr?: string
}

export function isSshCommandExitError(error: unknown): error is SshCommandExitError {
  return (
    error instanceof Error &&
    'exitCode' in error &&
    typeof error.exitCode === 'number' &&
    'stdout' in error &&
    typeof error.stdout === 'string'
  )
}

// Launch scripts run to ~30k characters; quoting one whole would bury the output in the shown error.
const MAX_QUOTED_COMMAND_CHARS = 300

/** The command as an error quotes it: short ones whole, long ones by their start and length. */
export function quotedCommandForError(command: string): string {
  const redacted = redactRelayInstallMarkerTokens(command)
  return redacted.length <= MAX_QUOTED_COMMAND_CHARS
    ? redacted
    : `${redacted.slice(0, MAX_QUOTED_COMMAND_CHARS)}... (${redacted.length} characters)`
}

export function sshCommandExitError(
  command: string,
  code: number,
  stdout: string,
  output = stdout.trim(),
  stderr = ''
): SshCommandExitError {
  const message = `Command "${quotedCommandForError(command)}" failed (exit ${code}): ${redactRelayInstallMarkerTokens(output)}`
  return Object.assign(new Error(message), {
    exitCode: code,
    stdout: redactRelayInstallMarkerTokens(stdout),
    ...(stderr ? { stderr: redactRelayInstallMarkerTokens(stderr) } : {})
  })
}

type ExecTransport = Pick<
  RemoteInstallTransport,
  'exec' | 'execWithClosedStdin' | 'usesSystemSshTransport'
>

function isCommandDecoderUnavailable(error: unknown): boolean {
  return (
    isSshCommandExitError(error) &&
    error.exitCode === REMOTE_COMMAND_DECODER_UNAVAILABLE_EXIT &&
    error.message.includes(REMOTE_COMMAND_DECODER_UNAVAILABLE)
  )
}

function isCommandStdinIncomplete(error: unknown): boolean {
  return (
    isSshCommandExitError(error) &&
    error.exitCode === REMOTE_COMMAND_STDIN_INCOMPLETE_EXIT &&
    error.message.includes(REMOTE_COMMAND_STDIN_INCOMPLETE)
  )
}

export async function execCommand(
  conn: ExecTransport,
  command: string,
  options?: ExecCommandOptions
): Promise<string> {
  try {
    return await execCommandWithStdinFallback(conn, command, options)
  } catch (error) {
    if (!options?.readOnly || !(error instanceof Error)) {
      throw error
    }
    const firstHang = execHangs.get(error)
    if (firstHang?.where !== 'reused_shell') {
      throw error
    }
    console.warn('[wsl] A read got no answer in a reused shell; asking in a process of its own')
    try {
      return await execCommandWithStdinFallback(conn, command, { ...options, secondTryOf: error })
    } catch (secondError) {
      const hang = secondError instanceof Error ? execHangs.get(secondError) : undefined
      // The first error itself comes back when no second try was made.
      if (hang && secondError !== error) {
        hang.where = 'both'
      }
      throw secondError
    }
  }
}

async function execCommandWithStdinFallback(
  conn: ExecTransport,
  command: string,
  options?: ExecCommandOptions
): Promise<string> {
  try {
    return await execCommandWithDecoderFallback(conn, command, options)
  } catch (error) {
    // The stdin reader rejects a short script before running it, so the exec-request wrapper can retry safely.
    if (options?.commandOverStdin === false || !isCommandStdinIncomplete(error)) {
      throw error
    }
    return execCommandWithDecoderFallback(conn, command, { ...options, commandOverStdin: false })
  }
}

async function execCommandWithDecoderFallback(
  conn: ExecTransport,
  command: string,
  options?: ExecCommandOptions
): Promise<string> {
  if (lacksCommandDecoder(conn)) {
    return execCommandOnce(conn, command, { ...options, compressCommand: false })
  }
  try {
    return await execCommandOnce(conn, command, {
      ...options,
      // stdin is single-use and cannot replay after a decoder miss.
      compressCommand: options?.compressCommand ?? !options?.stdin
    })
  } catch (error) {
    // Decoder checks precede script execution/input consumption, so plain retry has no side effects.
    if (
      options?.stdin ||
      options?.compressCommand === false ||
      !isCommandDecoderUnavailable(error)
    ) {
      throw error
    }
    rememberLacksCommandDecoder(conn)
    return execCommandOnce(conn, command, { ...options, compressCommand: false })
  }
}

async function execCommandOnce(
  conn: ExecTransport,
  command: string,
  options?: ExecCommandOptions
): Promise<string> {
  const { timeoutMs = EXEC_TIMEOUT_MS, readOnly, onStderr, stdin, ...execOptions } = options ?? {}
  const signal = options?.signal
  if (signal?.aborted) {
    throw createSshOperationAbortError()
  }
  // Capture transport at open: reconnect/disconnect may change the connection before this channel closes.
  const openedWithSystemSsh = conn.usesSystemSshTransport?.() === true
  // Fence login-shell startup stdout so banners/title escapes cannot become probe answers.
  const fence = execOptions.wrapCommand === false ? null : buildPosixStdoutFence(command, 'SSH')
  const readPayload = (stdout: string): string => fence?.readStdout(stdout) ?? stdout
  let channel: RemoteCommandChannel
  try {
    // Use closed stdin only when no input will be piped.
    channel =
      !stdin && conn.execWithClosedStdin
        ? await conn.execWithClosedStdin(fence?.command ?? command, {
            ...execOptions,
            commandOverStdin: execOptions.commandOverStdin ?? true
          })
        : await conn.exec(fence?.command ?? command, execOptions)
  } catch (error) {
    // Preserve identity/classifier fields while removing install-owner tokens.
    redactRelayInstallMarkerError(error)
    throw error
  }
  const limitMs =
    readOnly && channel.reusedShell ? Math.min(timeoutMs, REUSED_SHELL_READ_TIMEOUT_MS) : timeoutMs
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    // SSH packets can end mid-character; decoders carry partial bytes into the next packet.
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let settled = false
    let terminationError: SshCommandTerminationError | null = null
    let closeGraceTimer: ReturnType<typeof setTimeout> | null = null

    const cleanup = (): void => {
      clearTimeout(timeout)
      if (closeGraceTimer) {
        clearTimeout(closeGraceTimer)
      }
      signal?.removeEventListener('abort', onAbort)
      channel.off('error', fail)
      channel.stderr.off('error', fail)
      channel.off('data', onStdoutData)
      channel.stderr.off('data', onStderrData)
      channel.off('close', onClose)
      if (stdin) {
        stdin.off('error', fail)
        stdin.unpipe(channel.stdin)
        stdin.destroy()
      }
    }
    const settle = (fn: typeof resolve | typeof reject, val: string | Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      fn(val as never)
    }
    const guardUnconfirmedTeardown = (): void => {
      const swallowLateError = (): void => {}
      const cleanupGuards = (): void => {
        channel.off('error', swallowLateError)
        channel.stderr.off('error', swallowLateError)
        channel.off('close', cleanupGuards)
      }
      channel.on('error', swallowLateError)
      channel.stderr.on('error', swallowLateError)
      channel.once('close', cleanupGuards)
      // Drain discarded streams after bounded teardown so ssh2 can complete CHANNEL_CLOSE.
      channel.resume()
      channel.stderr.resume()
    }
    // Wait for CHANNEL_CLOSE before settling abort or sequential fallback can race sshd's held MaxSessions slot.
    const requestTermination = (error: Error): void => {
      if (terminationError) {
        return
      }
      terminationError = Object.assign(error, { sshChannelCloseConfirmed: false })
      clearTimeout(timeout)
      // Install locks must outlive possible remote mutations; prefer confirmed close but bound broken-transport teardown.
      closeGraceTimer = setTimeout(() => {
        guardUnconfirmedTeardown()
        settle(reject, error)
      }, COMMAND_CLOSE_GRACE_MS)
      channel.close()
    }
    const fail = (err: Error): void => {
      redactRelayInstallMarkerError(err)
      requestTermination(err)
    }
    const onAbort = (): void => requestTermination(createSshOperationAbortError())
    const onStdoutData = (data: Buffer): void => {
      stdout = appendExecOutputTail(stdout, stdoutDecoder.write(data))
    }
    const onStderrData = (data: Buffer): void => {
      stderr = appendExecOutputTail(stderr, stderrDecoder.write(data))
    }
    const onClose = (code: number): void => {
      stdout = appendExecOutputTail(stdout, stdoutDecoder.end())
      stderr = appendExecOutputTail(stderr, stderrDecoder.end())
      if (
        !terminationError &&
        openedWithSystemSsh &&
        (channel as SystemSshCommandChannel)._closeRequested
      ) {
        terminationError = Object.assign(createSshOperationAbortError(), {
          sshChannelCloseConfirmed: false
        })
      }
      if (terminationError) {
        // Local OpenSSH exit cannot prove remote command termination, especially through ControlMaster.
        if (!openedWithSystemSsh) {
          terminationError.sshChannelCloseConfirmed = true
        }
        settle(reject, terminationError)
      } else if (code !== 0) {
        // System SSH stderr is local client noise; prefer the remote command's merged stdout.
        const payload = readPayload(stdout)
        const output = [stderr.trim(), payload.trim()].filter(Boolean).join('\n')
        settle(reject, sshCommandExitError(command, code, payload, output, stderr))
      } else {
        if (stderr && onStderr) {
          onStderr(redactRelayInstallMarkerTokens(stderr))
        }
        settle(resolve, readPayload(stdout))
      }
    }
    const timerSetAt = performance.now()
    const timeout = setTimeout(() => {
      const error = Object.assign(
        new Error(`Command "${quotedCommandForError(command)}" timed out after ${limitMs / 1000}s`),
        { code: SSH_EXEC_TIMEOUT_CODE }
      )
      execHangs.set(error, {
        where: channel.reusedShell ? 'reused_shell' : 'own_process',
        lateMs: performance.now() - timerSetAt - limitMs
      })
      requestTermination(error)
    }, limitMs)

    // Handle stream errors from remote reboot instead of letting EventEmitter crash main.
    signal?.addEventListener('abort', onAbort, { once: true })
    channel.on('error', fail)
    channel.stderr.on('error', fail)
    channel.on('data', onStdoutData)
    channel.stderr.on('data', onStderrData)
    channel.on('close', onClose)
    if (stdin) {
      stdin.on('error', fail)
      // Pipe to .stdin: ssh2 aliases it to channel, while system SSH ends input only there.
      stdin.pipe(channel.stdin)
    }
    if (signal?.aborted) {
      onAbort()
    }
  })
}

function appendExecOutputTail(existing: string, chunk: string): string {
  const combined = existing + chunk
  return combined.length > MAX_EXEC_OUTPUT_CHARS ? combined.slice(-MAX_EXEC_OUTPUT_CHARS) : combined
}
