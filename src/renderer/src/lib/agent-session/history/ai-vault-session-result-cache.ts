import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { createListenerSet } from '#shared/collections/listener-set'
import type { ExecutionHostId, ExecutionHostScope } from '#shared/execution-host/execution-host'
import {
  aiVaultCachedDepthServes,
  aiVaultSessionDepthCovers,
  truncateAiVaultListResult
} from '#shared/ai-vault/scanning/ai-vault-session-depth'
import { AI_VAULT_SESSION_LIMIT_STEP, type AiVaultSessionLimit } from './ai-vault-session-limit'
import {
  forgetSavedAiVaultSession,
  readSavedAiVaultSessionList,
  type SavedAiVaultSessionList
} from './ai-vault-saved-session-lists'

const MAX_CACHED_SESSION_SCOPES = 8

type CachedSessionResult = {
  executionHostScope: ExecutionHostScope
  limit: AiVaultSessionLimit
  result: AiVaultListResult
  /** Outdated by a rescan or a chat link change: shown while refreshing, never reused as current. */
  stale: boolean
  /** Deletion leaves the other titles valid, but the list may need a replacement row. */
  incomplete?: boolean
}

const cachedSessionResults = new Map<string, CachedSessionResult>()

const listeners = createListenerSet()
export const subscribeAiVaultSessionResults = listeners.subscribe
type DeletionListener = (matches: (session: AiVaultSession) => boolean) => void
const deletionListeners = new Set<DeletionListener>()
const snapshots = new Map<ExecutionHostId, readonly AiVaultSession[]>()
const NO_SESSIONS: readonly AiVaultSession[] = []

export function subscribeAiVaultSessionDeletions(listener: DeletionListener): () => void {
  deletionListeners.add(listener)
  return () => deletionListeners.delete(listener)
}

function publishSessionResults(): void {
  snapshots.clear()
  listeners.notify()
}

/** Stable snapshots for title search, without restoring saved lists or requesting a scan. */
export function cachedAiVaultSessionsForHost(host: ExecutionHostId): readonly AiVaultSession[] {
  const snapshot = snapshots.get(host)
  if (snapshot) {
    return snapshot
  }
  const sessions = [...cachedSessionResults.values()].flatMap((entry) =>
    !entry.stale && entry.executionHostScope === host
      ? entry.result.sessions.slice(0, AI_VAULT_SESSION_LIMIT_STEP)
      : []
  )
  if (!sessions.length) {
    return NO_SESSIONS
  }
  snapshots.set(host, sessions)
  return sessions
}

export function aiVaultSessionResultCacheKey(
  executionHostScope: ExecutionHostScope,
  scopePaths: readonly string[],
  scopeOnly = false
): string {
  // JSON keeps the parts unambiguous: a path may legally contain any separator.
  return JSON.stringify([
    executionHostScope,
    ...(scopeOnly ? [{ scopeOnly }] : []),
    ...[...new Set(scopePaths)].sort()
  ])
}

export function readCachedAiVaultSessionResult(args: {
  key: string
  limit: AiVaultSessionLimit
  scopePaths: readonly string[]
}): AiVaultListResult | null {
  const cached = cachedSessionResults.get(args.key)
  if (
    !cached ||
    cached.stale ||
    cached.incomplete ||
    !aiVaultCachedDepthServes(cached.limit, args.limit, args.scopePaths)
  ) {
    return null
  }
  cachedSessionResults.delete(args.key)
  cachedSessionResults.set(args.key, cached)
  return truncateAiVaultListResult(cached.result, args.limit, args.scopePaths)
}

/** The last list this scope showed, current or not, from this run or a previous one, at the depth it holds. */
export async function readLastAiVaultSessionResult(args: {
  key: string
  limit: AiVaultSessionLimit
  scopePaths: readonly string[]
}): Promise<SavedAiVaultSessionList | null> {
  const last = cachedSessionResults.get(args.key) ?? (await readSavedAiVaultSessionList(args.key))
  if (!last) {
    return null
  }
  return aiVaultSessionDepthCovers(last.limit, args.limit)
    ? {
        limit: args.limit,
        result: truncateAiVaultListResult(last.result, args.limit, args.scopePaths)
      }
    : { limit: last.limit, result: last.result }
}

export function cacheAiVaultSessionResult(args: {
  key: string
  executionHostScope: ExecutionHostScope
  limit: AiVaultSessionLimit
  scopePaths: readonly string[]
  result: AiVaultListResult
  replaceHostEntries: boolean
}): void {
  if (args.replaceHostEntries) {
    markAiVaultSessionResultsStale((host) => host === args.executionHostScope)
  }
  cachedSessionResults.delete(args.key)
  cachedSessionResults.set(args.key, {
    executionHostScope: args.executionHostScope,
    limit: args.limit,
    result: args.result,
    stale: false
  })
  while (cachedSessionResults.size > MAX_CACHED_SESSION_SCOPES) {
    const oldestKey = cachedSessionResults.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    cachedSessionResults.delete(oldestKey)
  }
  publishSessionResults()
}

function markAiVaultSessionResultsStale(matches: (host: ExecutionHostScope) => boolean): void {
  for (const entry of cachedSessionResults.values()) {
    if (matches(entry.executionHostScope)) {
      entry.stale = true
    }
  }
}

export function invalidateAiVaultSessionResults(host: ExecutionHostScope): void {
  markAiVaultSessionResultsStale((entry) => entry === host || entry === 'all')
  publishSessionResults()
}

/** Drops a deleted session from every kept list, so no scope paints it while it rescans. */
export function forgetAiVaultSessionResult(
  sessionId: string,
  chat?: { hostId: ExecutionHostId; sessionId: string }
): void {
  // Search and the history list can represent one chat with different transcripts.
  const matches = (session: AiVaultSession) =>
    chat && session.structuredSession
      ? session.executionHostId === chat.hostId &&
        session.structuredSession.sessionId === chat.sessionId
      : session.id === sessionId
  for (const entry of cachedSessionResults.values()) {
    const sessions = entry.result.sessions.filter((session) => !matches(session))
    if (sessions.length !== entry.result.sessions.length) {
      entry.result = { ...entry.result, sessions, fingerprint: undefined }
      entry.incomplete = true
    }
  }
  deletionListeners.forEach((listener) => listener(matches))
  publishSessionResults()
  void forgetSavedAiVaultSession(sessionId)
}
