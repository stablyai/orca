import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultListResult,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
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
import {
  completeList,
  incomingTitles,
  indexTitleChat,
  retireTitle,
  sameTitle,
  unavailableTitleHosts,
  type CachedSessionResult,
  type TitleChats,
  type TitleSlot
} from './ai-vault-session-title-replay'

const MAX_CACHED_SESSION_SCOPES = 8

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

function titleSessionsForHost(
  entry: CachedSessionResult,
  host: ExecutionHostId
): readonly TitleSlot[] | undefined {
  if (
    entry.stale ||
    entry.rescannedHosts?.has(host) ||
    (entry.executionHostScope !== host && entry.executionHostScope !== 'all')
  ) {
    return undefined
  }
  return entry.titleSessions ?? entry.result.sessions
}

/** Stable snapshots for title search, without restoring saved lists or requesting a scan. */
export function cachedAiVaultSessionsForHost(host: ExecutionHostId): readonly AiVaultSession[] {
  const snapshot = snapshots.get(host)
  if (snapshot) {
    return snapshot
  }
  const unique = new Set<AiVaultSession>()
  for (const entry of cachedSessionResults.values()) {
    const titles = titleSessionsForHost(entry, host)
    if (!titles) {
      continue
    }
    let count = 0
    for (const session of titles) {
      if (session.executionHostId === host) {
        if ('id' in session) {
          unique.add(session)
        }
        if (++count === AI_VAULT_SESSION_LIMIT_STEP) {
          break
        }
      }
    }
  }
  if (!unique.size) {
    return NO_SESSIONS
  }
  const sessions = [...unique]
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

type SessionResultUpdate = {
  key: string
  executionHostScope: ExecutionHostScope
  limit: AiVaultSessionLimit
  scopePaths: readonly string[]
  scopeOnly?: boolean
  result: AiVaultListResult
  replaceHostEntries: boolean
}

export function cacheAiVaultSessionResult(args: SessionResultUpdate): void {
  const { executionHostScope: host, result } = args
  if (result.cancelled) {
    return
  }
  const previous = cachedSessionResults.get(args.key)
  cachedSessionResults.delete(args.key)
  const titleSessions = supersedeTitles(args, previous)
  cachedSessionResults.set(args.key, {
    executionHostScope: host,
    limit: args.limit,
    result,
    titleSessions,
    refresh: args.replaceHostEntries
      ? { paths: args.scopeOnly ? args.scopePaths : [], scans: result.remoteScanIds }
      : previous?.refresh,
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

function supersedeTitles(
  args: SessionResultUpdate,
  previous: CachedSessionResult | undefined
): readonly TitleSlot[] | undefined {
  const { executionHostScope: host, result, replaceHostEntries: force } = args
  const failed = unavailableTitleHosts(args)
  const complete = completeList(args)
  const paths = args.scopeOnly && args.scopePaths.length ? args.scopePaths : undefined
  if (host !== 'all') {
    if (!result.sessions.length && failed.size) {
      return previous && titleSessionsForHost(previous, host)
    }
    if (force && !paths && complete && !failed.size) {
      markAiVaultSessionResultsStale(host, 'rescan')
      return
    }
  }

  const sessions =
    force || host === 'local'
      ? result.sessions
      : incomingTitles(result, previous, cachedSessionResults.values())
  const filtered = sessions === result.sessions ? undefined : sessions
  const entries = [...cachedSessionResults.values()].filter(
    (entry) => !entry.stale && (host === 'all' || titleSessionsForHost(entry, host))
  )
  const prior = previous && !previous.stale && (paths || failed.size) ? previous : undefined
  if (!prior && (!entries.length || (!force && !sessions.length))) {
    return filtered
  }
  const chats: TitleChats = new Map()
  for (const session of sessions) {
    if ('id' in session && (host === 'all' || session.executionHostId === host)) {
      indexTitleChat(chats, session)
    }
  }
  const scope = force || prior ? paths : undefined
  const local = scope && createAiVaultScopeCwdMatcher(scope)
  const remote =
    scope && scope.length > AI_VAULT_SCOPE_PATHS_MAX_COUNT
      ? createAiVaultScopeCwdMatcher(scope.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT))
      : local
  const inScope = (session: TitleSlot) => {
    const match = session.executionHostId === 'local' ? local : remote
    return match && aiVaultSessionInScope(match, session)
  }
  const unavailable = (id: ExecutionHostId) => failed.has(id) || failed.has('all')

  // A scoped request may have reused a full list. Keep uncovered titles it alone held.
  const carry = uncoveredTitles(prior, chats, unavailable, paths ? inScope : undefined)

  const retain = (slot: TitleSlot, limit: AiVaultSessionLimit): TitleSlot | undefined => {
    const id = slot.executionHostId
    if (host !== 'all' && host !== id) {
      return slot
    }
    const rows = chats.get(id)
    // A remote can return no rows after its last chat is deleted. Its receipt distinguishes
    // that successful empty scan from a host omitted from the merged request.
    const scanned =
      id === 'local' ||
      id === host ||
      rows !== undefined ||
      result.remoteScanIds?.[id] !== undefined
    const covered = force && complete && !unavailable(id) && scanned
    if (covered && paths && inScope(slot)) {
      // A complete scoped rescan leaves an unlimited list with just its other scopes.
      return limit === 'unlimited' ? undefined : retireTitle(slot)
    }
    if (!('id' in slot)) {
      return slot
    }
    const chat = slot.structuredSession
    const next = chat && rows?.get(chat.sessionId)
    if (!next) {
      return covered && !paths ? retireTitle(slot) : slot
    }
    // Preserve equal titles in place so switching scopes cannot reorder ties.
    return (id !== 'local' && next.hostPairingRevision !== slot.hostPairingRevision) ||
      sameTitle(next, slot)
      ? slot
      : retireTitle(slot)
  }
  pruneTitles(entries, retain, carry, force ? host : undefined)
  const kept = [...carry.values()].flatMap((rows) => [...rows.values()])
  return kept.length ? [...sessions, ...kept] : filtered
}

// A carried title must have occupied a searchable slot in its original list.
function countTitleSlot(counts: Map<ExecutionHostId, number>, slot: TitleSlot): boolean {
  const host = slot.executionHostId
  const count = (counts.get(host) ?? 0) + 1
  counts.set(host, count)
  return count <= AI_VAULT_SESSION_LIMIT_STEP
}

function uncoveredTitles(
  prior: CachedSessionResult | undefined,
  chats: TitleChats,
  unavailable: (host: ExecutionHostId) => boolean,
  inScope?: (session: AiVaultSession) => boolean | undefined
): TitleChats {
  const carry: TitleChats = new Map()
  if (!prior) {
    return carry
  }
  const counts = new Map<ExecutionHostId, number>()
  for (const session of prior.titleSessions ?? prior.result.sessions) {
    if (!countTitleSlot(counts, session) || !('id' in session)) {
      continue
    }
    const { executionHostId: id, structuredSession: chat } = session
    if (!chat || prior.rescannedHosts?.has(id) || chats.get(id)?.has(chat.sessionId)) {
      continue
    }
    if ((unavailable(id) && !chats.has(id)) || (inScope && !inScope(session))) {
      indexTitleChat(carry, session)
    }
  }
  return carry
}

function pruneTitles(
  entries: CachedSessionResult[],
  retain: (session: TitleSlot, limit: AiVaultSessionLimit) => TitleSlot | undefined,
  carry: TitleChats,
  refreshedHost?: ExecutionHostScope
): void {
  for (const entry of entries) {
    if (entry.executionHostScope === refreshedHost) {
      entry.incomplete = true
    }
    const titles = entry.titleSessions ?? entry.result.sessions
    const counts = carry.size ? new Map<ExecutionHostId, number>() : undefined
    let remaining: TitleSlot[] | undefined
    for (let i = 0; i < titles.length; i++) {
      const slot = titles[i]
      const session = retain(slot, entry.limit)
      if (session !== slot) {
        remaining ??= titles.slice(0, i)
      }
      if (session === undefined) {
        continue
      }
      remaining?.push(session)
      if (!counts || !countTitleSlot(counts, session) || !('id' in session)) {
        continue
      }
      const { executionHostId: id, structuredSession: chat } = session
      const rows = carry.get(id)
      if (
        rows &&
        chat &&
        !entry.rescannedHosts?.has(id) &&
        rows.get(chat.sessionId)?.hostPairingRevision === session.hostPairingRevision
      ) {
        rows.delete(chat.sessionId)
      }
    }
    if (remaining) {
      entry.titleSessions = remaining
    }
  }
}

function markAiVaultSessionResultsStale(
  host: ExecutionHostScope,
  reason: 'rescan' | 'invalidate'
): void {
  for (const entry of cachedSessionResults.values()) {
    if (
      entry.executionHostScope === host ||
      (reason === 'invalidate' && entry.executionHostScope === 'all')
    ) {
      entry.stale = true
    } else if (entry.executionHostScope === 'all' && host !== 'all') {
      entry.rescannedHosts ??= new Set()
      entry.rescannedHosts.add(host)
    }
  }
}

export function invalidateAiVaultSessionResults(host: ExecutionHostScope): void {
  markAiVaultSessionResultsStale(host, 'invalidate')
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
    const titles = entry.titleSessions ?? entry.result.sessions
    entry.titleSessions = titles.map((slot) =>
      'id' in slot && matches(slot) ? retireTitle(slot) : slot
    )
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
