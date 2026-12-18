import { readFileSync } from 'node:fs'
import { getDaemonPidPath } from '../../launch/daemon-spawner'
import { parseDaemonPidFile, type ParsedDaemonPid } from './daemon-pid-file-parse'
import { getPsProcessIdentityAsync, type ProcessIdentity } from './daemon-process-identity-query'
import { queryWindowsProcess } from './daemon-process-inspection'
import {
  START_TIME_TOLERANCE_MS,
  getProcessStartedAtMs,
  startTimesWithinTolerance
} from './daemon-process-start-time'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  isStartupDiagnosticsEnabled,
  logStartupDiagnostic
} from '../../../startup/diagnostics/startup-diagnostics'

// Windows OS creation precedes Node self-report; allow bootstrap delays from antivirus or disk pressure.
const WIN32_START_TIME_TOLERANCE_MS = 10_000

// Packaged macOS staged the Rust daemon under `Application Support`; its own argv names that path again,
// which tells one spaced executable path apart from a wrapper followed by a relative argument.
function argvRepeatsExecutablePath(commandLine: string, candidate: string): boolean {
  return ['--entry-path', '--spawner-exec-path'].some((flag) =>
    commandLine.includes(`${flag} ${candidate}`)
  )
}

function extractExecutableToken(commandLine: string): string {
  const trimmed = commandLine.trimStart()
  if (trimmed.length === 0) {
    return ''
  }
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    const closingQuote = trimmed.indexOf(quote, 1)
    return closingQuote === -1 ? trimmed.slice(1) : trimmed.slice(1, closingQuote)
  }
  const nulIndex = trimmed.indexOf('\0')
  if (nulIndex !== -1) {
    return trimmed.slice(0, nulIndex)
  }
  // Unquoted Windows absolute executable paths may contain spaces (e.g., C:\Program Files\...).
  if (/^[a-z]:\\/i.test(trimmed)) {
    const exeMatch = /^([a-z]:\\(?:(?!\s+[-/]).)*?\.exe)(?=\s|$)/i.exec(trimmed)
    if (exeMatch) {
      return exeMatch[1]
    }
  }
  // Unquoted macOS `ps` output may contain spaces inside `.app/` bundle paths before CLI flags.
  if (trimmed.startsWith('/')) {
    const argIndex = trimmed.search(/\s+(?:-|\/)/)
    const candidate = (argIndex === -1 ? trimmed : trimmed.slice(0, argIndex)).trimEnd()
    if (
      !/\s/.test(candidate) ||
      candidate.includes('.app/') ||
      argvRepeatsExecutablePath(trimmed, candidate)
    ) {
      return candidate
    }
  }
  const spaceIndex = trimmed.search(/\s/)
  return spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)
}

function isRustTerminalHostExecutable(commandLine: string): boolean {
  const executable = extractExecutableToken(commandLine)
  if (!executable) {
    return false
  }
  const normalized = executable.toLowerCase()
  if (normalized.startsWith('\\\\?\\pipe\\') || normalized.startsWith('\\\\.\\pipe\\')) {
    return false
  }
  const basename = normalized.slice(
    Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\')) + 1
  )
  return basename === 'topo-terminal-host' || basename === 'topo-terminal-host.exe'
}

export function commandLineMatchesDaemon(
  commandLine: string,
  socketPath: string,
  tokenPath: string,
  launchSocketPath?: string | null,
  launchTokenPath?: string | null,
  requiredLaunchNonce?: string,
  expectedLaunchNonce?: string
): boolean {
  const args =
    requiredLaunchNonce !== undefined || expectedLaunchNonce !== undefined
      ? commandLine.split(commandLine.includes('\0') ? '\0' : /\s+/)
      : null
  if (requiredLaunchNonce !== undefined && args) {
    const index = args.indexOf('--launch-nonce')
    if (
      index === -1 ||
      index !== args.lastIndexOf('--launch-nonce') ||
      args[index + 1] !== requiredLaunchNonce
    ) {
      return false
    }
  } else if (expectedLaunchNonce !== undefined && args) {
    const index = args.indexOf('--launch-nonce')
    if (
      index !== -1 &&
      (index !== args.lastIndexOf('--launch-nonce') || args[index + 1] !== expectedLaunchNonce)
    ) {
      return false
    }
  }
  const isDaemonBinary =
    commandLine.includes('daemon-entry') ||
    commandLine.includes('daemon-relay-entry') ||
    isRustTerminalHostExecutable(commandLine)
  if (!isDaemonBinary) {
    return false
  }
  const matchesCanonical = commandLine.includes(socketPath) && commandLine.includes(tokenPath)
  const matchesLaunch =
    typeof launchSocketPath === 'string' &&
    launchSocketPath.length > 0 &&
    typeof launchTokenPath === 'string' &&
    launchTokenPath.length > 0 &&
    commandLine.includes(launchSocketPath) &&
    commandLine.includes(launchTokenPath)
  return matchesCanonical || matchesLaunch
}

export function isNoSuchProcessError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
}

/** Inspection failures are unknown, never proof that a live daemon lost ownership. */
export type DaemonProcessIdentity = 'match' | 'mismatch' | 'unknown'

async function queryWindowsProcessIdentity(pid: number): Promise<ProcessIdentity | null> {
  const startedAt = performance.now()
  try {
    const evidence = await queryWindowsProcess(pid)
    // A signal-live PID with an absent or denied table row has unknown identity.
    return evidence.status === 'present' && evidence.commandLine
      ? { commandLine: evidence.commandLine, startedAtMs: evidence.startedAtMs }
      : null
  } finally {
    if (isStartupDiagnosticsEnabled()) {
      logStartupDiagnostic('daemon-pid-check', {
        t: Math.round(performance.now()),
        pid,
        ms: Math.round(performance.now() - startedAt)
      })
    }
  }
}

export async function inspectDaemonProcessIdentity(
  pid: number,
  socketPath: string,
  tokenPath: string,
  startedAtMs: number | null,
  launchSocketPath?: string | null,
  launchTokenPath?: string | null,
  requiredLaunchNonce?: string,
  expectedLaunchNonce?: string
): Promise<DaemonProcessIdentity> {
  const probeSignalZero = (): 'alive' | 'exited' | 'denied' => {
    try {
      process.kill(pid, 0)
      return 'alive'
    } catch (error) {
      return isNoSuchProcessError(error) ? 'exited' : 'denied'
    }
  }
  const initialLiveness = probeSignalZero()
  if (initialLiveness !== 'alive') {
    // Only ESRCH proves absence; EPERM must immediately refuse ownership cleanup.
    return initialLiveness === 'exited' ? 'mismatch' : 'unknown'
  }

  const requireStart = requiredLaunchNonce !== undefined
  const matches = (commandLine: string) =>
    commandLineMatchesDaemon(
      commandLine,
      socketPath,
      tokenPath,
      launchSocketPath,
      launchTokenPath,
      requiredLaunchNonce,
      expectedLaunchNonce
    )
  const verdict = (
    cmdMatches: boolean,
    actualStartedAtMs: number | null,
    toleranceMs: number
  ): DaemonProcessIdentity => {
    if (!cmdMatches) {
      return 'mismatch'
    }
    if (startTimesWithinTolerance(actualStartedAtMs, startedAtMs, toleranceMs, requireStart)) {
      return 'match'
    }
    // Matching live PID and argv with unavailable or skewed start time cannot authorize a kill or prove exit.
    return 'unknown'
  }

  if (process.platform === 'win32') {
    const identity = await queryWindowsProcessIdentity(pid)
    if (identity === null) {
      return probeSignalZero() === 'exited' ? 'mismatch' : 'unknown'
    }
    // Image names alone cannot distinguish a recycled PID from this protocol endpoint.
    return verdict(
      matches(identity.commandLine),
      identity.startedAtMs,
      WIN32_START_TIME_TOLERANCE_MS
    )
  }

  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
    return verdict(matches(cmdline), getProcessStartedAtMs(pid), START_TIME_TOLERANCE_MS)
  } catch {
    const identity = await getPsProcessIdentityAsync(pid)
    if (!identity) {
      return probeSignalZero() === 'exited' ? 'mismatch' : 'unknown'
    }
    return verdict(matches(identity.commandLine), identity.startedAtMs, START_TIME_TOLERANCE_MS)
  }
}

async function getDaemonCommandLine(pid: number): Promise<string | null> {
  if (process.platform === 'win32') {
    return (await queryWindowsProcessIdentity(pid))?.commandLine ?? null
  }

  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8')
  } catch {
    return (await getPsProcessIdentityAsync(pid))?.commandLine ?? null
  }
}

export type DaemonLaunchIdentity = 'match' | 'mismatch' | 'unknown'

export async function getDaemonLaunchIdentity(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  expectedEntryPath: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<DaemonLaunchIdentity> {
  const parsedPid = await readVerifiedDaemonPid(runtimeDir, socketPath, tokenPath, protocolVersion)
  if (!parsedPid) {
    return 'unknown'
  }

  if (parsedPid.entryPath) {
    return parsedPid.entryPath === expectedEntryPath ? 'match' : 'mismatch'
  }

  // Older records lack entryPath; use argv to avoid adopting a daemon from a deleted sibling checkout.
  const commandLine = await getDaemonCommandLine(parsedPid.pid)
  if (!commandLine) {
    return 'unknown'
  }
  return commandLine.includes(expectedEntryPath) ? 'match' : 'mismatch'
}

export async function readVerifiedDaemonPid(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<ParsedDaemonPid | null> {
  let parsedPid: ParsedDaemonPid | null
  try {
    parsedPid = parseDaemonPidFile(
      readFileSync(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
    )
  } catch {
    return null
  }

  if (
    !parsedPid ||
    (await inspectDaemonProcessIdentity(
      parsedPid.pid,
      socketPath,
      tokenPath,
      parsedPid.startedAtMs,
      parsedPid.launchSocketPath,
      parsedPid.launchTokenPath
    )) !== 'match'
  ) {
    return null
  }

  return parsedPid
}
