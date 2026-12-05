import { StringDecoder } from 'node:string_decoder'
import type { StartupFailureDiagnosisContext } from './lsp-jdtls-startup-diagnosis'

export const STARTUP_FAILURE_COOLDOWN_MS = 60_000
const MAX_DETAIL_CHARS = 200
const MAX_STDERR_LINES = 20
// Servers can stream stderr without newlines; keep each line's head (the exception type) bounded.
const MAX_STDERR_LINE_CHARS = 2_000

const JVM_NOISE_PATTERNS = [
  /^WARNING:/,
  /^Picked up (?:_JAVA_OPTIONS|JAVA_TOOL_OPTIONS)\b/,
  /VM warning:/
]
const WINDOWS_PAUSE_NOISE_RE = /\s*Press any key to continue(?:\s*\.)*\s*/gi

function stripStartupNoise(text: string): string {
  return text.replace(WINDOWS_PAUSE_NOISE_RE, ' ').replace(/\s+/g, ' ').trim()
}

function isJvmNoiseLine(line: string): boolean {
  return JVM_NOISE_PATTERNS.some((pattern) => pattern.test(line))
}

export class LspStderrTail {
  private readonly decoder = new StringDecoder('utf8')
  private buffer = ''
  private readonly lines: string[] = []

  push(chunk: Buffer): string {
    const decoded = this.decoder.write(chunk)
    this.appendText(decoded)
    return decoded
  }

  flush(): void {
    const rest = this.decoder.end()
    if (rest) {
      this.appendText(rest)
    }
    const trimmed = this.buffer.trim()
    if (trimmed) {
      this.pushLine(trimmed)
    }
    this.buffer = ''
  }

  getLastLine(): string | null {
    const pending = this.buffer.trim()
    if (pending && !isJvmNoiseLine(pending)) {
      return pending
    }
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const line = this.lines[i]
      if (!isJvmNoiseLine(line)) {
        return line
      }
    }
    return null
  }

  private appendText(raw: string): void {
    this.buffer += raw
    const parts = this.buffer.split(/\r?\n/)
    this.buffer = (parts.pop() ?? '').slice(0, MAX_STDERR_LINE_CHARS)
    for (const part of parts) {
      const trimmed = part.trim()
      if (trimmed) {
        this.pushLine(trimmed)
      }
    }
  }

  private pushLine(line: string): void {
    this.lines.push(line.slice(0, MAX_STDERR_LINE_CHARS))
    if (this.lines.length > MAX_STDERR_LINES) {
      this.lines.shift()
    }
  }
}

export class LspTransportExitError extends Error {
  readonly command: string
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdoutOutput: string | null
  readonly lastStderrLine: string | null

  constructor(options: {
    command: string
    exitCode: number | null
    signal: NodeJS.Signals | null
    stdoutOutput?: string | null
    lastStderrLine: string | null
  }) {
    const status =
      options.exitCode !== null
        ? `exited with code ${options.exitCode}`
        : options.signal
          ? `terminated by ${options.signal}`
          : 'exited'
    const primary =
      stripStartupNoise(options.stdoutOutput ?? '') ||
      stripStartupNoise(options.lastStderrLine ?? '')
    const detail = primary ? `: ${primary}` : ''
    super(`${options.command} ${status}${detail}`)
    this.name = 'LspTransportExitError'
    this.command = options.command
    this.exitCode = options.exitCode
    this.signal = options.signal
    this.stdoutOutput = options.stdoutOutput ?? null
    this.lastStderrLine = options.lastStderrLine
  }
}

export type LspStartupFailure = {
  reason: string
  failedAt: number
  expiresAt: number
}

function commandDisplayName(command: string): string {
  return command.split(/[\\/]/).pop() || command
}

function truncateDetail(detail: string): string {
  const collapsed = stripStartupNoise(detail)
  if (collapsed.length <= MAX_DETAIL_CHARS) {
    return collapsed
  }
  return `${collapsed.slice(0, MAX_DETAIL_CHARS - 3)}...`
}

export function formatStartupFailureReason(command: string, error: unknown): string {
  const name = commandDisplayName(command)
  if (error instanceof LspTransportExitError) {
    const status =
      error.exitCode !== null
        ? `exited during startup (code ${error.exitCode})`
        : error.signal
          ? `terminated during startup (${error.signal})`
          : 'exited during startup'
    // Prefer leftover non-JSON-RPC stdout (e.g. Equinox/jdtls error messages) over stderr.
    const detail =
      truncateDetail(error.stdoutOutput ?? '') || truncateDetail(error.lastStderrLine ?? '')
    return detail ? `${name} ${status}: ${detail}` : `${name} ${status}`
  }
  const message = error instanceof Error ? error.message : String(error)
  const detail = truncateDetail(message)
  return detail ? `${name} failed to start: ${detail}` : `${name} failed to start`
}

export class LspStartupFailureTracker {
  private readonly failures = new Map<string, LspStartupFailure>()

  private key(command: string, worktreePath: string): string {
    return `${command}\0${worktreePath}`
  }

  getActive(command: string, worktreePath: string, now = Date.now()): LspStartupFailure | null {
    const entryKey = this.key(command, worktreePath)
    const entry = this.failures.get(entryKey)
    if (!entry) {
      return null
    }
    if (now >= entry.expiresAt) {
      this.failures.delete(entryKey)
      return null
    }
    return entry
  }

  record(
    command: string,
    worktreePath: string,
    error: unknown,
    reasonOverride?: string | null,
    now = Date.now(),
    displayName?: string
  ): LspStartupFailure {
    const failure: LspStartupFailure = {
      reason: reasonOverride?.trim() || formatStartupFailureReason(displayName ?? command, error),
      failedAt: now,
      expiresAt: now + STARTUP_FAILURE_COOLDOWN_MS
    }
    this.failures.set(this.key(command, worktreePath), failure)
    return failure
  }

  async recordFromError(
    server: {
      name?: string
      command: string
      diagnoseStartupFailure?: (context: StartupFailureDiagnosisContext) => Promise<string | null>
    },
    worktreePath: string,
    error: unknown,
    now = Date.now()
  ): Promise<LspStartupFailure> {
    const diagnosed =
      server.diagnoseStartupFailure && error instanceof LspTransportExitError
        ? await server
            .diagnoseStartupFailure({
              command: server.command,
              exitCode: error.exitCode,
              signal: error.signal,
              stdoutOutput: error.stdoutOutput,
              lastStderrLine: error.lastStderrLine
            })
            .catch(() => null)
        : null
    return this.record(server.command, worktreePath, error, diagnosed, now, server.name)
  }

  /** No cooldown: only a retry clears it, since the old server may still hold the workspace data. */
  recordUnverifiedTeardown(
    server: { name?: string; command: string },
    worktreePath: string,
    now = Date.now()
  ): LspStartupFailure {
    const name = commandDisplayName(server.name ?? server.command)
    const failure: LspStartupFailure = {
      reason: `${name} may still be running after it was stopped; retry once it has exited`,
      failedAt: now,
      expiresAt: Number.POSITIVE_INFINITY
    }
    this.failures.set(this.key(server.command, worktreePath), failure)
    return failure
  }

  /** Another language on the same command must not lift an unverified-teardown block. */
  clearAfterStart(command: string, worktreePath: string): void {
    const entryKey = this.key(command, worktreePath)
    if (this.failures.get(entryKey)?.expiresAt !== Number.POSITIVE_INFINITY) {
      this.failures.delete(entryKey)
    }
  }

  clear(command: string, worktreePath: string): void {
    this.failures.delete(this.key(command, worktreePath))
  }

  clearAll(): void {
    this.failures.clear()
  }
}
