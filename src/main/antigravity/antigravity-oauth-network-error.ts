import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../shared/agent-session/failures/agent-session-failure'
import { redactString } from '../../shared/observability/redactor'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { ACP_AUTH_REQUIRED_CODE } from '../acp/launch/acp-auth-error-classifier'
import type { AcpAgentError } from '../acp/transport/acp-errors'
import {
  openLocalRegularFile,
  readFileHandleBytes
} from '../filesystem/local-file-io/local-regular-file-read'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const MAX_LOG_TAIL_BYTES = 64 * 1024
const MAX_RAW_CAUSE_CHARS = 1024
const MAX_DETAIL_CHARS = 240
const MAX_FALLBACK_LOG_STATS = 8
const LAUNCH_MTIME_GRACE_MS = 5_000

const ACP_SERVER_LOG_NAME = /^acp-server-.+\.log$/
const BOOT_BOUNDARY_LINE = /\b(?:Starting ACP server|Booting backend)\b/
const OAUTH_NETWORK_ERROR_LINE =
  /(?:token refresh failed due to network error|keyringAuth: token validation failed due to network error(?:\s*\([^)]*\))?):\s*(.+)$/
const OAUTH_SUPERSEDED_LINE =
  /\b(?:OAuth: authenticated successfully|keyringAuth: saved token invalid:|token refreshed, new expiry=|token refresh failed: oauth2:)/

// Go's url.Error prefix (`Post "https://oauth2.googleapis.com/token": `) makes the generic
// redactor read `token": dial` as a secret assignment and garble the network cause.
const GO_POST_URL_ERROR_PREFIX = /\bPost "(?:[^"\\\r\n]|\\.)*":\s*/g
const SENSITIVE_URL_PATTERN = /https?:\/\/[^\s"'<>]*[?#][^\s"'<>]*/gi
const GOOGLE_SECRET_PATTERN =
  /(?<![A-Za-z0-9._-])(?:ya29\.[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9._-])|(?<![A-Za-z0-9/_-])(?:1\/\/[A-Za-z0-9._-]{16,}|4\/[0-9A-Za-z_-]{15,})(?![A-Za-z0-9/_-])/gi
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?(?![A-Za-z0-9.-]))[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g
const REDACTED_TAG_PATTERN = /\[redacted(?::[^\]]+)?\]/g

export const ANTIGRAVITY_AUTH_UNREACHABLE_MESSAGE =
  "Antigravity couldn't reach Google to verify your sign-in."

/** Signals that agy's -32000 came from a transient network error while refreshing Google OAuth. */
export class AntigravityOAuthNetworkError extends Error {
  constructor(readonly detail: string) {
    super(
      detail
        ? `${ANTIGRAVITY_AUTH_UNREACHABLE_MESSAGE} (${detail})`
        : ANTIGRAVITY_AUTH_UNREACHABLE_MESSAGE
    )
    this.name = 'AntigravityOAuthNetworkError'
  }
}

export type AntigravityAcpLogTarget = { kind: 'file'; path: string } | { kind: 'dir'; path: string }

export function sanitizeAntigravityNetworkCause(raw: string): string {
  const bounded = sliceAtCodeUnitLimit(raw, MAX_RAW_CAUSE_CHARS)
  const withoutPostUrl = bounded.replace(GO_POST_URL_ERROR_PREFIX, '')
  const plain = stripAnsiEscapeSequences(withoutPostUrl).replace(
    TERMINAL_CONTROL_CHARACTER_PATTERN,
    ''
  )
  const redacted = redactString(plain.replace(SENSITIVE_URL_PATTERN, '[redacted]'))
    .replace(GOOGLE_SECRET_PATTERN, '[redacted]')
    .replace(EMAIL_PATTERN, '[redacted]')
    .replace(REDACTED_TAG_PATTERN, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (redacted.length <= MAX_DETAIL_CHARS) {
    return redacted
  }
  return `${sliceAtCodeUnitLimit(redacted, MAX_DETAIL_CHARS - 1).trimEnd()}…`
}

/** Lines from agy's latest boot boundary on; an earlier boot cannot explain this launch. */
export function latestAntigravityLogSectionLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (BOOT_BOUNDARY_LINE.test(lines[index]!)) {
      return lines.slice(index)
    }
  }
  return lines
}

/** Reads the latest agy ACP boot section in `text` for a Google OAuth token refresh network error. */
export function parseAntigravityOAuthNetworkErrorFromLog(text: string): { detail: string } | null {
  let matched: string | null = null
  for (const line of latestAntigravityLogSectionLines(text)) {
    if (OAUTH_SUPERSEDED_LINE.test(line)) {
      matched = null
      continue
    }
    const network = OAUTH_NETWORK_ERROR_LINE.exec(line)
    if (network?.[1]) {
      matched = network[1]
    }
  }
  if (matched === null) {
    return null
  }
  return { detail: sanitizeAntigravityNetworkCause(matched) }
}

function readGoFlagValue(
  args: readonly string[],
  index: number
): { flag: string; value: string; nextIndex: number } | null {
  const token = args[index]
  if (!token || !token.startsWith('-') || token === '-') {
    return null
  }
  const separator = token.indexOf('=')
  const flag = (separator === -1 ? token : token.slice(0, separator)).replace(/^--?/, '')
  if (!flag) {
    return null
  }
  if (separator !== -1) {
    return { flag, value: token.slice(separator + 1), nextIndex: index }
  }
  const next = args[index + 1]
  if (next === undefined) {
    return null
  }
  return { flag, value: next, nextIndex: index + 1 }
}

/** Resolves where `agy acp` writes its server log for this launch's flags and environment. */
export function resolveAntigravityAcpLogTarget(input: {
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
}): AntigravityAcpLogTarget {
  const platform = input.platform ?? process.platform
  let logFile: string | undefined
  let geminiDir: string | undefined
  let appDataDir: string | undefined
  let cliDirName: string | undefined
  for (let index = 0; index < input.args.length; index += 1) {
    if (input.args[index] === '--') {
      break
    }
    const parsed = readGoFlagValue(input.args, index)
    if (!parsed) {
      continue
    }
    if (
      parsed.flag === 'log-file' ||
      parsed.flag === 'cli_log_file' ||
      parsed.flag === 'cli-log-file'
    ) {
      logFile = parsed.value
      index = parsed.nextIndex
    } else if (parsed.flag === 'gemini-dir' || parsed.flag === 'gemini_dir') {
      geminiDir = parsed.value
      index = parsed.nextIndex
    } else if (parsed.flag === 'app-data-dir' || parsed.flag === 'app_data_dir') {
      appDataDir = parsed.value
      index = parsed.nextIndex
    } else if (parsed.flag === 'cli_dir_name' || parsed.flag === 'cli-dir-name') {
      cliDirName = parsed.value
      index = parsed.nextIndex
    }
  }
  if (logFile) {
    return { kind: 'file', path: resolve(input.cwd, logFile) }
  }
  const resolvedGemini = geminiDir
    ? resolve(input.cwd, geminiDir)
    : join(antigravityUserHome(input.env, platform), '.gemini')
  // agy joins `--app-data-dir` beneath `--gemini-dir` with Go `filepath.Join` even when absolute.
  const appDataRoot = join(resolvedGemini, appDataDir || 'antigravity-cli')
  const logBase = cliDirName ? join(appDataRoot, cliDirName) : appDataRoot
  return { kind: 'dir', path: join(logBase, 'log') }
}

async function readRegularLogTail(
  filePath: string,
  minMtimeMs?: number
): Promise<{ text: string; mtimeMs: number } | null> {
  const opened = await openLocalRegularFile(filePath).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    const { handle, stats } = opened
    if (minMtimeMs !== undefined && stats.mtimeMs < minMtimeMs) {
      return null
    }
    const length = Math.min(stats.size, MAX_LOG_TAIL_BYTES)
    const start = Math.max(0, stats.size - length)
    const buffer = await readFileHandleBytes(handle, start, length)
    return { text: buffer.toString('utf8'), mtimeMs: stats.mtimeMs }
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

async function pickNewestLogFile(
  dirPath: string,
  names: readonly string[],
  minMtimeMs?: number
): Promise<string | null> {
  let newest: { path: string; mtimeMs: number } | null = null
  for (const name of names) {
    const filePath = join(dirPath, name)
    const stats = await fs.lstat(filePath).catch(() => null)
    if (!stats?.isFile()) {
      continue
    }
    if (minMtimeMs !== undefined && stats.mtimeMs < minMtimeMs) {
      continue
    }
    if (!newest || stats.mtimeMs > newest.mtimeMs) {
      newest = { path: filePath, mtimeMs: stats.mtimeMs }
    }
  }
  return newest?.path ?? null
}

/** Reads the newest agy ACP server log for this launch, or an explicit `--log-file`. */
export async function readAntigravityAcpLogText(
  input: {
    args: readonly string[]
    cwd: string
    env: Readonly<Record<string, string | undefined>>
    pid?: number
    launchedAtMs?: number
    platform?: NodeJS.Platform
  },
  options: { requireLaunchProcess?: true } = {}
): Promise<string | null> {
  const target = resolveAntigravityAcpLogTarget(input)
  const minMtimeMs =
    input.launchedAtMs === undefined ? undefined : input.launchedAtMs - LAUNCH_MTIME_GRACE_MS
  if (target.kind === 'file') {
    const tail = await readRegularLogTail(target.path, minMtimeMs)
    return tail ? tail.text : null
  }
  const entries = await fs.readdir(target.path).catch(() => null)
  if (!entries) {
    return null
  }
  const serverLogs = entries.filter((name) => ACP_SERVER_LOG_NAME.test(name))
  if (serverLogs.length === 0) {
    return null
  }
  let chosen: string | null = null
  if (input.pid !== undefined) {
    const pidSuffix = `-${input.pid}.log`
    const pidMatches = serverLogs
      .filter((name) => name.endsWith(pidSuffix))
      .sort()
      .toReversed()
      .slice(0, MAX_FALLBACK_LOG_STATS)
    chosen = await pickNewestLogFile(target.path, pidMatches, minMtimeMs)
  }
  if (!chosen && minMtimeMs !== undefined && options.requireLaunchProcess !== true) {
    // Fallback when agy ran behind a shim/wrapper whose PID differs from agy's own PID.
    const recentCandidates = [...serverLogs].sort().toReversed().slice(0, MAX_FALLBACK_LOG_STATS)
    chosen = await pickNewestLogFile(target.path, recentCandidates, minMtimeMs)
  }
  if (!chosen) {
    return null
  }
  const tail = await readRegularLogTail(chosen)
  return tail ? tail.text : null
}

/** Checks the launched `agy acp` server log for a Google OAuth token refresh network error. */
export async function readAntigravityOAuthNetworkError(input: {
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string | undefined>>
  pid?: number
  launchedAtMs?: number
  platform?: NodeJS.Platform
}): Promise<{ detail: string } | null> {
  const text = await readAntigravityAcpLogText(input)
  return text ? parseAntigravityOAuthNetworkErrorFromLog(text) : null
}

/** Reclassifies an agy `-32000` error when its ACP log proves a Google OAuth refresh network error. */
export async function classifyAntigravityAuthError(
  error: AcpAgentError,
  context: {
    args: readonly string[]
    cwd: string
    env: Readonly<Record<string, string>>
    pid?: number
    launchedAtMs?: number
    antigravityChatAuth?: AntigravityChatAuthConfig
  }
): Promise<Error | null> {
  if (
    error.code !== ACP_AUTH_REQUIRED_CODE ||
    (context.antigravityChatAuth &&
      context.antigravityChatAuth.method !== 'oauth-personal' &&
      context.antigravityChatAuth.method !== 'oauth-business')
  ) {
    return null
  }
  const found = await readAntigravityOAuthNetworkError(context)
  if (!found) {
    return null
  }
  const refusal = new AgentSessionAcquisitionRefusal(
    ANTIGRAVITY_AUTH_UNREACHABLE_MESSAGE,
    'antigravityAuthUnreachable'
  )
  return found.detail
    ? withProviderDiagnostic(refusal, providerDiagnostic(found.detail, 'log'))
    : refusal
}
