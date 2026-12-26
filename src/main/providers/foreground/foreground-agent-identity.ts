import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import {
  getAgentExecutableIdentityProbe,
  resolveWrapperProbePrefixArgs
} from '../../../shared/agent-launch/catalog/agent-executable-identity'
import {
  recognizeAgentProcess,
  recognizeAgentProcessFromCommandLine,
  requiresVerifiedForegroundAgent
} from '../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '../../../shared/process-observation/tables/process-table-index'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '../../../shared/process-observation/tables/process-table-snapshot'
import { hasControllingTty } from '../../../shared/terminal/pty/native-process/posix-controlling-terminal'
import type { WindowsProcessRow } from './windows/process-rows'
import {
  readPaneConsoleProcessIds,
  readWindowsConsoleAttachedProcessIds
} from './windows/console-attached-processes'
import {
  normalizeExecutableBasename,
  normalizeProcessStartToken,
  readFileIdentityStamp,
  readProcessExecutablePath,
  readProcessStartToken,
  resolveForegroundScriptProbeTarget,
  SCRIPT_WRAPPER_RUNTIMES,
  splitForegroundCommandTokens
} from './foreground-process-executable-reader'
import {
  resetForegroundExecutableProbeCache,
  verifyCachedForegroundExecutableProbe
} from './foreground-executable-verification-cache'

const SCRIPT_EXTENSION_RE = /\.(?:js|mjs|cjs|ts|mts|cts)$/i

export type ForegroundIdentityCandidate = {
  agent: TuiAgent
  pid: number
  /** Incarnation marker bound to this PID (POSIX startTime or Windows creationTimeMs). */
  startToken: string
  command: string
}

export type ForegroundIdentityVerificationDeps = {
  platform?: NodeJS.Platform
  readExecutablePath?: (pid: number, command: string) => Promise<string | null>
  readProcessCwd?: (pid: number) => Promise<string | null>
  readStartToken?: (pid: number) => Promise<string | null>
  readConsoleAttachedProcessIds?: (memberPid: number) => Promise<ReadonlySet<number> | null>
  deadlineMs?: number
  probeExecutable?: (args: {
    agent: TuiAgent
    executablePath: string
    probeArgs: readonly string[]
  }) => Promise<boolean | null>
}

/** Verify that the live foreground process (bound to PID + start marker + binary/script) actually is `candidate.agent`. */
export async function verifyForegroundProcessAgentIdentity(
  candidate: ForegroundIdentityCandidate,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<boolean> {
  const probe = getAgentExecutableIdentityProbe(candidate.agent)
  if (!probe) {
    return true
  }
  const startToken = normalizeProcessStartToken(candidate.startToken)
  if (!Number.isSafeInteger(candidate.pid) || candidate.pid <= 0 || !startToken) {
    return false
  }
  const platform = deps.platform ?? process.platform
  const executablePath = await (deps.readExecutablePath
    ? deps.readExecutablePath(candidate.pid, candidate.command)
    : readProcessExecutablePath(candidate.pid, candidate.command, platform))
  if (!executablePath || executablePath.endsWith(' (deleted)')) {
    return false
  }
  const verifyStart = deps.readStartToken ?? ((pid: number) => readProcessStartToken(pid, platform))
  const liveStart = normalizeProcessStartToken(await verifyStart(candidate.pid))
  if (!liveStart || liveStart !== startToken) {
    return false
  }
  const execBase = normalizeExecutableBasename(executablePath)
  if (isShellProcess(execBase)) {
    return false
  }
  const binaryStamp = await readFileIdentityStamp(executablePath)
  if (!binaryStamp) {
    return false
  }
  let probeArgs: string[] = [...probe.args]
  let stamp = binaryStamp
  let cacheable = true
  if (SCRIPT_WRAPPER_RUNTIMES.has(execBase)) {
    const target = await resolveForegroundScriptProbeTarget({
      pid: candidate.pid,
      command: candidate.command,
      executablePath,
      platform,
      readCwd: deps.readProcessCwd
    })
    if (!target) {
      return false
    }
    probeArgs = [...target.prefixArgs, ...probe.args]
    stamp = `${binaryStamp}|${target.scriptStamp}`
    if (target.envFileStamps === null) {
      cacheable = false
    } else if (target.envFileStamps.length > 0) {
      stamp = `${stamp}|${target.envFileStamps.join('|')}`
    }
  }
  const verdict = await verifyCachedForegroundExecutableProbe({
    cacheKey: cacheable
      ? `${candidate.agent}:${candidate.pid}:${startToken}:${executablePath}:${JSON.stringify(probeArgs)}:${stamp}`
      : null,
    agent: candidate.agent,
    executablePath,
    probeArgs,
    deadlineMs: deps.deadlineMs,
    probeExecutable: deps.probeExecutable
  })
  if (!verdict) {
    return false
  }
  const liveAfterProbe = normalizeProcessStartToken(await verifyStart(candidate.pid))
  return liveAfterProbe === startToken
}

function matchVerificationAgentInCommand(
  command: string,
  platform: NodeJS.Platform
): TuiAgent | null {
  const recognized = recognizeAgentProcessFromCommandLine(command)
  if (
    recognized &&
    isTuiAgent(recognized.agent) &&
    requiresVerifiedForegroundAgent(recognized.agent)
  ) {
    return recognized.agent
  }
  const tokens = splitForegroundCommandTokens(command, platform)
  const first = tokens[0]
  if (!first || !SCRIPT_WRAPPER_RUNTIMES.has(normalizeExecutableBasename(first))) {
    return null
  }
  const scriptToken = resolveWrapperProbePrefixArgs(first, tokens.slice(1))?.at(-1)
  if (!scriptToken) {
    return null
  }
  const scriptBase = (scriptToken.split(/[\\/]/).pop() ?? '')
    .toLowerCase()
    .replace(SCRIPT_EXTENSION_RE, '')
  const scriptAgent = recognizeAgentProcess(scriptBase)?.agent
  return scriptAgent && isTuiAgent(scriptAgent) && requiresVerifiedForegroundAgent(scriptAgent)
    ? scriptAgent
    : null
}

function selectVerificationRow<T extends { pid: number; command: string; depth?: number }>(
  rows: readonly T[],
  platform: NodeJS.Platform
): { agent: TuiAgent; row: T } | null {
  const matches = rows.flatMap((row) => {
    const agent = matchVerificationAgentInCommand(row.command, platform)
    return agent ? [{ agent, row }] : []
  })
  if (matches.length === 0 || new Set(matches.map((entry) => entry.agent)).size > 1) {
    return null
  }
  matches.sort((a, b) => (b.row.depth ?? 0) - (a.row.depth ?? 0))
  return matches[0]
}

export async function resolveVerifiedPosixForegroundAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root || !root.tpgid || root.tpgid <= 0 || !hasControllingTty(root.tty)) {
    return null
  }
  const foreground = [{ ...root, depth: 0 }, ...collectDescendantsFromIndex(index, rootPid)].filter(
    (row) => row.pgid === root.tpgid && row.tty === root.tty && !/[TZ]/.test(row.stat)
  )
  if (
    foreground.length === 0 ||
    foreground.some((row) => unreadableArgvName(row.command) !== null)
  ) {
    return null
  }
  const matched = selectVerificationRow(foreground, deps.platform ?? process.platform)
  if (!matched || !matched.row.startTime) {
    return null
  }
  const candidate = {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken: matched.row.startTime,
    command: matched.row.command
  }
  return (await verifyForegroundProcessAgentIdentity(candidate, deps)) ? matched.agent : null
}

export async function resolveVerifiedTtyGroupForegroundAgent(
  rows: readonly ProcessTableRow[],
  foregroundPgid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const foreground = rows.filter((row) => row.pgid === foregroundPgid && !/[TZ]/.test(row.stat))
  if (
    foreground.length === 0 ||
    foreground.some((row) => unreadableArgvName(row.command) !== null)
  ) {
    return null
  }
  const platform = deps.platform ?? process.platform
  const matched = selectVerificationRow(foreground, platform)
  if (!matched) {
    return null
  }
  const startToken =
    normalizeProcessStartToken(matched.row.startTime) ||
    normalizeProcessStartToken(
      await (deps.readStartToken
        ? deps.readStartToken(matched.row.pid)
        : readProcessStartToken(matched.row.pid, platform))
    )
  if (!startToken) {
    return null
  }
  const candidate = {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken,
    command: matched.row.command
  }
  return (await verifyForegroundProcessAgentIdentity(candidate, deps)) ? matched.agent : null
}

export async function resolveVerifiedWindowsForegroundAgent(
  rows: readonly WindowsProcessRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root) {
    return null
  }
  const candidates = collectDescendantsFromIndex(index, rootPid)
  const readConsole =
    deps.readConsoleAttachedProcessIds ??
    ((memberPid: number) => readWindowsConsoleAttachedProcessIds(memberPid))
  const consoleProcessIds = await readPaneConsoleProcessIds(
    rootPid,
    {
      candidates,
      anchorRow: null,
      ...(root.creationTimeMs !== undefined ? { rootCreationTimeMs: root.creationTimeMs } : {})
    },
    (candidate) => matchVerificationAgentInCommand(candidate.command, 'win32') !== null,
    readConsole
  ).catch(() => null)
  if (!consoleProcessIds) {
    return null
  }
  const attached = candidates.filter((row) => consoleProcessIds.has(row.pid))
  const matched = selectVerificationRow(attached, 'win32')
  if (
    !matched ||
    matched.row.creationTimeMs === undefined ||
    // Query-denied rows leave `command` empty or collapse it to `name` without an absolute image path; fail closed.
    !matched.row.command ||
    matched.row.command === matched.row.name
  ) {
    return null
  }
  const candidate = {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken: String(matched.row.creationTimeMs),
    command: matched.row.command
  }
  return (await verifyForegroundProcessAgentIdentity(candidate, { ...deps, platform: 'win32' }))
    ? matched.agent
    : null
}

/** @internal - tests need an isolated foreground verification cache between cases. */
export function _resetForegroundAgentIdentityCache(): void {
  resetForegroundExecutableProbeCache()
}
