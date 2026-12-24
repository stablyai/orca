import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, resolve, win32 } from 'node:path'
import type { AiVaultDeleteSessionResult } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { configuredAdditionalCodexHomePaths } from '../discovery/ai-vault-scan-roots'
import { listHostCodexRolloutHomeSources } from '../../codex/history/cleanup/codex-host-rollout-homes'
import { codexRolloutThreadId } from '../../codex/history/cleanup/codex-rollout-names'
import { hasCodexWriterLock } from '../../codex/history/cleanup/codex-rollout-writer-lock'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER,
  type CodexAccountHomeCandidate
} from '../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { WSL_CODEX_RUNTIME_HOME_SEGMENTS } from '../../pty/shell-startup/codex-home-wsl-env'
import {
  CODEX_DELETE_SESSION_ID_PATTERN,
  deleteCodexSessionWithCli
} from './session-delete-command'

const ROLLOUT_FILE = /^rollout-.+\.jsonl(?:\.zst)?$/i
const WSL_CODEX_HOME_SEGMENTS = [['.codex'], WSL_CODEX_RUNTIME_HOME_SEGMENTS] as const

export type CodexHostSessionDeleteArgs = {
  filePath: string
  sessionId?: string
  executionHostId?: ExecutionHostId
  wslHomeDirs: readonly string[]
}

/** Delete a Codex rollout through `codex delete`, in the home that owns this rollout. */
export async function deleteHostCodexSession(
  args: CodexHostSessionDeleteArgs,
  onAlreadyAbsent?: () => void
): Promise<AiVaultDeleteSessionResult> {
  const agent = 'codex' as const
  if (normalizeExecutionHostId(args.executionHostId) !== LOCAL_EXECUTION_HOST_ID) {
    return { outcome: 'rejected', agent, reason: 'non-local-host' }
  }
  const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : ''
  const rolloutThreadId = codexThreadIdFromRolloutPath(filePath)
  const suppliedId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
  if (rolloutThreadId && suppliedId && rolloutThreadId.toLowerCase() !== suppliedId.toLowerCase()) {
    return { outcome: 'rejected', agent, reason: 'invalid-path' }
  }
  const sessionId = rolloutThreadId ?? suppliedId
  if (!filePath || !sessionId || !CODEX_DELETE_SESSION_ID_PATTERN.test(sessionId)) {
    return { outcome: 'rejected', agent, reason: 'invalid-path' }
  }

  const target = await resolveCodexDeleteTarget(filePath, args.wslHomeDirs)
  if (!target) {
    return { outcome: 'rejected', agent, reason: 'path-outside-known-roots' }
  }

  const result = await deleteCodexSessionWithCli({
    homePath: target.homePath,
    sessionId,
    ...(target.wslDistro ? { wslDistro: target.wslDistro } : {})
  })
  if (result.outcome === 'not-found') {
    onAlreadyAbsent?.()
  }
  if (result.outcome !== 'failed') {
    return { outcome: 'deleted' }
  }
  // The CLI hides the reason; a writer lock proves the thread is still open somewhere.
  const lockHome = target.wslHomePath ?? target.homePath
  if (await hasCodexWriterLock([lockHome], filePath)) {
    return { outcome: 'rejected', agent, reason: 'session-in-use' }
  }
  console.warn('[ai-vault] Codex session delete failed:', result.error)
  return { outcome: 'failed', agent, error: result.error }
}

/** Reverted rollouts append a rollout id; the thread id is the UUID before it. */
export function codexThreadIdFromRolloutPath(filePath: string): string | null {
  return codexRolloutThreadId(filePath.split(/[\\/]/).at(-1) ?? '')
}

async function resolveCodexDeleteTarget(
  filePath: string,
  wslHomeDirs: readonly string[]
): Promise<{ homePath: string; wslDistro?: string; wslHomePath?: string } | null> {
  if (!ROLLOUT_FILE.test(filePath.split(/[\\/]/).at(-1) ?? '')) {
    return null
  }
  const wsl = parseWslUncPath(filePath)
  if (wsl) {
    const normalizedLinuxPath = posix.normalize(wsl.linuxPath)
    return (
      wslCodexDeleteTarget(wsl.distro, normalizedLinuxPath, wslHomeDirs) ??
      additionalWslCodexTarget(wsl.distro, normalizedLinuxPath)
    )
  }
  const resolvedPath = resolve(filePath)
  const homes = await listHostCodexDeleteHomesAsync()
  const homePath = codexHomeContainingFile(homes, resolvedPath)
  return homePath ? { homePath } : null
}

async function listHostCodexDeleteHomesAsync(): Promise<string[]> {
  const { homes, accounts } = await listHostCodexRolloutHomeSources({})
  const ownedAccounts = await resolveOwnedAccountHomesAsync(accounts)
  const seen = new Set<string>()
  const unique: string[] = []
  for (const home of [...homes, ...ownedAccounts, ...configuredAdditionalCodexHomePaths()]) {
    if (!home || !isAbsolute(home) || parseWslUncPath(home)) {
      continue
    }
    const key = normalizeRuntimePathForComparison(home)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(home)
    }
  }
  return unique
}

async function resolveOwnedAccountHomesAsync(
  candidates: readonly CodexAccountHomeCandidate[]
): Promise<string[]> {
  const systemHome = await realpath(resolve(getSystemCodexHomePath())).catch(() =>
    resolve(getSystemCodexHomePath())
  )
  const verified = await Promise.all(
    candidates.map(({ accountsRoot, accountId }) =>
      verifyOwnedManagedHomeAsync(accountsRoot, accountId, systemHome)
    )
  )
  return verified.filter((home): home is string => home !== null)
}

async function verifyOwnedManagedHomeAsync(
  accountsRoot: string,
  accountId: string,
  canonicalSystemHome: string
): Promise<string | null> {
  const resolvedRoot = resolve(accountsRoot)
  const candidateHome = resolve(join(resolvedRoot, accountId, 'home'))
  const [canonicalRoot, canonicalHome] = await Promise.all([
    realpath(resolvedRoot).catch(() => null),
    realpath(candidateHome).catch(() => null)
  ])
  if (!canonicalRoot || !canonicalHome) {
    return null
  }
  if (
    canonicalHome === canonicalRoot ||
    !isPathInsideOrEqual(canonicalRoot, canonicalHome) ||
    isPathInsideOrEqual(canonicalSystemHome, canonicalHome)
  ) {
    return null
  }
  for (const markerName of [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER]) {
    const markerPath = join(canonicalHome, markerName)
    try {
      const stats = await lstat(markerPath)
      if (!stats.isFile()) {
        return null
      }
      const contents = await readFile(markerPath, 'utf-8')
      return contents.trim() === accountId ? canonicalHome : null
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
    }
  }
  return null
}

function additionalWslCodexTarget(
  distro: string,
  linuxFilePath: string
): { homePath: string; wslDistro: string; wslHomePath: string } | null {
  for (const homePath of configuredAdditionalCodexHomePaths()) {
    const parsed = parseWslUncPath(homePath)
    if (
      parsed?.distro.toLowerCase() === distro.toLowerCase() &&
      isRolloutUnderWslHome(posix.normalize(parsed.linuxPath), linuxFilePath)
    ) {
      return {
        homePath: posix.normalize(parsed.linuxPath),
        wslDistro: distro,
        wslHomePath: homePath
      }
    }
  }
  return null
}

export function wslCodexDeleteTarget(
  distro: string,
  linuxFilePath: string,
  wslHomeDirs: readonly string[]
): { homePath: string; wslDistro: string; wslHomePath: string } | null {
  const normalizedFile = posix.normalize(linuxFilePath)
  for (const homeDir of wslHomeDirs) {
    const parsed = parseWslUncPath(homeDir)
    if (!parsed || parsed.distro.toLowerCase() !== distro.toLowerCase()) {
      continue
    }
    const baseLinuxHome = posix.normalize(parsed.linuxPath)
    for (const segments of WSL_CODEX_HOME_SEGMENTS) {
      const homePath = posix.join(baseLinuxHome, ...segments)
      if (isRolloutUnderWslHome(homePath, normalizedFile)) {
        return { homePath, wslDistro: distro, wslHomePath: win32.join(homeDir, ...segments) }
      }
    }
  }
  return null
}

/** The Codex home whose sessions or archived_sessions folder owns this rollout, if any. */
export function codexHomeContainingFile(homes: readonly string[], filePath: string): string | null {
  return homes.find((homePath) => isRolloutUnderNativeHome(homePath, filePath)) ?? null
}

function isRolloutUnderNativeHome(homePath: string, filePath: string): boolean {
  return ['sessions', 'archived_sessions'].some((dir) =>
    isPathInsideOrEqual(join(homePath, dir), filePath)
  )
}

function isRolloutUnderWslHome(homePath: string, filePath: string): boolean {
  return ['sessions', 'archived_sessions'].some((dir) =>
    isPathInsideOrEqual(posix.join(homePath, dir), filePath)
  )
}
