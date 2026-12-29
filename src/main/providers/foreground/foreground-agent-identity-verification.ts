import path from 'node:path'
import {
  getAgentExecutableStaticIdentity,
  isScriptWrapperRuntime,
  normalizeCommandBasename,
  resolveWrapperProbePrefixArgs,
  matchStepScriptTarget,
  type StepScriptTarget
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import {
  DEADLINE_PASSED,
  beforeDeadline,
  monotonicNow
} from '#shared/concurrency/deadline-settle-notifier'
import { verifyLocalExecutableStaticIdentity } from '../../agent-executable/agent-executable-static-identity'
import {
  normalizeProcessStartToken,
  readProcessArgv,
  readProcessCwd,
  readProcessExecutablePath,
  readProcessStartToken,
  splitForegroundCommandTokens
} from './foreground-process-executable-reader'
import {
  hasLikelyStepPathBoundary,
  matchVerificationAgentInCommandTokens,
  trimExactForegroundArgv,
  type ForegroundArgvReader,
  type ForegroundIdentityCandidate
} from './foreground-agent-identity-selection'

export type ForegroundIdentityVerificationDeps = {
  stepScriptTarget?: StepScriptTarget
  platform?: NodeJS.Platform
  readExecutablePath?: (pid: number, command: string) => Promise<string | null>
  readProcessCwd?: (pid: number) => Promise<string | null>
  readStartToken?: (pid: number) => Promise<string | null>
  readProcessArgv?: (pid: number) => Promise<readonly string[] | null>
  readConsoleAttachedProcessIds?: (memberPid: number) => Promise<ReadonlySet<number> | null>
  /** Fresh POSIX process table after verification, so a process that lost the foreground is rejected. */
  readFreshSnapshot?: () => Promise<readonly ProcessTableRow[] | null>
  deadlineMs?: number
}

export const exactArgvReader = (
  deps: Pick<ForegroundIdentityVerificationDeps, 'readProcessArgv'>,
  platform: NodeJS.Platform
): ForegroundArgvReader | undefined =>
  platform === 'linux' || platform === 'darwin'
    ? (deps.readProcessArgv ?? ((pid: number) => readProcessArgv(pid, platform)))
    : undefined

function wrapperNeedsProcessCwd(prefix: readonly string[], platform: NodeJS.Platform): boolean {
  const api = platform === 'win32' ? path.win32 : path.posix
  const scriptToken = prefix.at(-1)
  if (!scriptToken || !api.isAbsolute(scriptToken)) {
    return true
  }
  const envFiles = collectRuntimeEnvFileArguments(prefix.slice(0, -1))
  return envFiles?.some((entry) => !api.isAbsolute(entry.path)) ?? false
}

function sameTokens(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((token, index) => token === right[index])
}

async function resolveVerificationTokens(
  candidate: ForegroundIdentityCandidate,
  platform: NodeJS.Platform,
  readArgv: ForegroundArgvReader | undefined,
  stepScriptTarget?: StepScriptTarget
): Promise<{ tokens: readonly string[]; exact: boolean } | null> {
  const displayTokens = (): readonly string[] =>
    splitForegroundCommandTokens(candidate.command, platform)
  if (platform !== 'linux' && platform !== 'darwin') {
    return { tokens: displayTokens(), exact: false }
  }
  const suspected = hasLikelyStepPathBoundary(candidate.command, stepScriptTarget)
  const exactTokens = candidate.exactArgv
    ? trimExactForegroundArgv(candidate.exactArgv, stepScriptTarget)
    : suspected && readArgv
      ? await readArgv(candidate.pid)
          .catch(() => null)
          .then((raw) => (raw ? trimExactForegroundArgv(raw, stepScriptTarget) : null))
      : null
  if (!candidate.exactArgv && !suspected) {
    return { tokens: displayTokens(), exact: false }
  }
  return exactTokens &&
    matchVerificationAgentInCommandTokens(exactTokens, platform, stepScriptTarget) ===
      candidate.agent
    ? { tokens: exactTokens, exact: true }
    : null
}

export async function waitForCallerDeadline<T>(
  pending: Promise<T>,
  deadlineMs: number | undefined
): Promise<T | null> {
  if (deadlineMs === undefined) {
    return await pending
  }
  const remainingMs = deadlineMs - Date.now()
  if (remainingMs <= 0) {
    return null
  }
  try {
    const settled = await beforeDeadline(pending, monotonicNow() + remainingMs)
    return settled === DEADLINE_PASSED ? null : settled
  } catch {
    return null
  }
}

/** Verify that the live foreground process (bound to PID + start marker + binary/script) actually is `candidate.agent`. */
export async function verifyForegroundProcessAgentIdentity(
  candidate: ForegroundIdentityCandidate,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<boolean> {
  if (!getAgentExecutableStaticIdentity(candidate.agent)) {
    return true
  }
  if (deps.deadlineMs !== undefined && Date.now() >= deps.deadlineMs) {
    return false
  }
  const pending = verifyForegroundProcessAgentIdentityCore(candidate, deps).catch(() => false)
  return (await waitForCallerDeadline(pending, deps.deadlineMs)) === true
}

async function verifyForegroundProcessAgentIdentityCore(
  candidate: ForegroundIdentityCandidate,
  deps: ForegroundIdentityVerificationDeps
): Promise<boolean> {
  const startToken = normalizeProcessStartToken(candidate.startToken)
  if (!Number.isSafeInteger(candidate.pid) || candidate.pid <= 0 || !startToken) {
    return false
  }
  const platform = deps.platform ?? process.platform
  const readExecutable =
    deps.readExecutablePath ??
    ((pid: number, command: string) => readProcessExecutablePath(pid, command, platform))
  const executablePath = await readExecutable(candidate.pid, candidate.command)
  if (!executablePath || executablePath.endsWith(' (deleted)')) {
    return false
  }
  const verifyStart = deps.readStartToken ?? ((pid: number) => readProcessStartToken(pid, platform))
  const liveStart = normalizeProcessStartToken(await verifyStart(candidate.pid))
  if (!liveStart || liveStart !== startToken) {
    return false
  }
  const execBase = normalizeCommandBasename(executablePath)
  if (isShellProcess(execBase)) {
    return false
  }
  const readArgv = exactArgvReader(deps, platform)
  const target = deps.stepScriptTarget
  if (target && executablePath !== target.executablePath) {
    return false
  }
  const resolvedTokens = await resolveVerificationTokens(candidate, platform, readArgv, target)
  if (!resolvedTokens) {
    return false
  }
  const { tokens, exact } = resolvedTokens
  const runtime = target?.runtime ?? executablePath
  const wrapperPrefix = target
    ? matchStepScriptTarget(tokens[0], tokens.slice(1), target)
    : isScriptWrapperRuntime(executablePath)
      ? resolveWrapperProbePrefixArgs(executablePath, tokens.slice(1))
      : null
  if ((target || isScriptWrapperRuntime(runtime)) && !wrapperPrefix?.at(-1)) {
    return false
  }
  let cwd: string | undefined
  if (wrapperPrefix && wrapperNeedsProcessCwd(wrapperPrefix, platform)) {
    const readCwd = deps.readProcessCwd ?? ((pid: number) => readProcessCwd(pid, platform))
    const processCwd = await readCwd(candidate.pid).catch(() => null)
    if (!processCwd) {
      return false
    }
    cwd = processCwd
  }
  const verdict = await verifyLocalExecutableStaticIdentity({
    agent: candidate.agent,
    executablePath: runtime,
    wrapperPrefixArgs: wrapperPrefix ?? [],
    ...(cwd !== undefined ? { cwd } : {}),
    platform
  })
  if (verdict !== true) {
    return false
  }
  const liveStartAfter = normalizeProcessStartToken(await verifyStart(candidate.pid))
  if (liveStartAfter !== startToken) {
    return false
  }
  const executableAfter = await readExecutable(candidate.pid, candidate.command)
  if (
    !executableAfter ||
    executableAfter.endsWith(' (deleted)') ||
    executableAfter !== executablePath
  ) {
    return false
  }
  if (exact) {
    const rawAfter = readArgv ? await readArgv(candidate.pid).catch(() => null) : null
    const tokensAfter = rawAfter ? trimExactForegroundArgv(rawAfter, target) : null
    if (!tokensAfter || !sameTokens(tokensAfter, tokens)) {
      return false
    }
  }
  return true
}
