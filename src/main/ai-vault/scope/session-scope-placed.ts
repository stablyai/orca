import { basename, extname } from 'node:path'
import {
  aiVaultSessionInScope,
  type createAiVaultScopeCwdMatcher
} from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { splitOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { CLAUDE_SESSION_UUID } from '../scanners/claude/session-scanner-claude-archive'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileCandidate
} from '../session-scanner-types'
import { scopeOnlyScan } from './session-scope-cwd'

export type ScopePlacement = {
  discoveryPaths: readonly string[]
  ownedKeys: ReadonlySet<string> | null
  placedKeys: ReadonlySet<string> | null
}

/** Include placed sessions' source dirs during discovery only; `admitSession` still enforces `scopePaths`. */
export function effectiveDiscoveryScopePaths(options: AiVaultScanOptions): readonly string[] {
  const scopePaths = options.scopePaths ?? []
  if (!scopeOnlyScan(options) || !options.scopePlacedPaths?.length || scopePaths.length === 0) {
    return scopePaths
  }
  return [...new Set([...scopePaths, ...options.scopePlacedPaths])]
}

export function resolveScopePlacement(options: AiVaultScanOptions): ScopePlacement {
  const scopeOnly = scopeOnlyScan(options)
  return {
    discoveryPaths: effectiveDiscoveryScopePaths(options),
    ownedKeys:
      scopeOnly && options.scopeWorkspaceSharesPath && options.scopeOwnedSessionKeys
        ? new Set(options.scopeOwnedSessionKeys)
        : null,
    placedKeys:
      scopeOnly && options.scopePlacedSessionKeys?.length
        ? new Set(options.scopePlacedSessionKeys)
        : null
  }
}

export function isPlacedJournalCandidate(
  candidate: SessionFileCandidate,
  placedKeys: ReadonlySet<string> | null
): boolean {
  const journal = placedKeys ? splitOrcaJournalSessionPath(candidate.file.path) : null
  return journal !== null && placedKeys!.has(`${candidate.agent}\0${journal.orcaSessionId}`)
}

export function bucketSessionIds(
  agent: AiVaultSession['agent'],
  keys: ReadonlySet<string> | null
): ReadonlySet<string> | undefined {
  if (agent !== 'claude' || !keys) {
    return undefined
  }
  const prefix = `${agent}\0`
  return new Set(
    [...keys].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
  )
}

export function bucketPlacementIds(agent: AiVaultSession['agent'], placement: ScopePlacement) {
  const placedSessionIds = bucketSessionIds(agent, placement.placedKeys)
  const ownedSessionIds = bucketSessionIds(agent, placement.ownedKeys)
  return {
    ...(placedSessionIds ? { placedSessionIds } : {}),
    ...(ownedSessionIds ? { ownedSessionIds } : {})
  }
}

export function classifyBucketFile(
  path: string,
  placedSessionIds?: ReadonlySet<string>,
  ownedSessionIds?: ReadonlySet<string>
): 'placed' | 'skip' | 'check' {
  const sessionId = basename(path, extname(path))
  if (placedSessionIds?.has(sessionId)) {
    return 'placed'
  }
  if (ownedSessionIds && CLAUDE_SESSION_UUID.test(sessionId) && !ownedSessionIds.has(sessionId)) {
    return 'skip'
  }
  return 'check'
}

export function recordBucketFile(
  path: string,
  file: FileWithMtime,
  isPlaced: boolean,
  placed: Map<string, FileWithMtime> | undefined,
  collected: Map<string, FileWithMtime>,
  limit: number,
  addBounded: (map: Map<string, FileWithMtime>, limit: number, file: FileWithMtime) => void
): void {
  if (isPlaced && placed) {
    placed.set(path, file)
    return
  }
  addBounded(collected, limit, file)
}

export function admitsScopedSession(
  session: AiVaultSession,
  inScope: ReturnType<typeof createAiVaultScopeCwdMatcher>,
  placement: ScopePlacement,
  checkCwd: boolean
): boolean {
  const key = `${session.agent}\0${session.sessionId}`
  if (placement.placedKeys?.has(key) === true) {
    return true
  }
  if (placement.ownedKeys && !placement.ownedKeys.has(key)) {
    return false
  }
  return !checkCwd || aiVaultSessionInScope(inScope, session)
}
