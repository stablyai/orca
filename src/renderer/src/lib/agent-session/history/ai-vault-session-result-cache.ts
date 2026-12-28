import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  afterAiVaultSessionRemoval,
  type AiVaultListResult,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { chatDeletionChannel, matchDeletedChat, type DeletedChat } from './ai-vault-chat-deletions'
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
import { borrowedTitle, hasNewerScan, protectsTitle, titleReconciler } from './ai-vault-title-order'
import {
  beforeDeletion,
  completeList,
  countTitleSlot,
  observeTitleReply,
  originalTitleSlots,
  preserveTitleRanks,
  predatesDeletion,
  recentTitleDeletions,
  rememberDeletedTitle,
  rememberTitleScans,
  titleReadScope,
  incomingTitles,
  indexTitleChat,
  indexTitleSlots,
  retireTitle,
  sameTitle,
  sameSource,
  unavailableTitleHosts,
  type CachedSessionResult,
  type SessionResultUpdate,
  type TitleChats,
  type TitleDeletion,
  type TitleSlot
} from './ai-vault-session-title-replay'

const MAX_CACHED_SESSION_SCOPES = 8

type SessionList = CachedSessionResult & {
  // Scoped to the cache entry so eviction or a new snapshot releases the deleted IDs.
  removed?: {
    fingerprint: string
    rows: Map<string, { slot: TitleSlot; pairingRevision?: number; deletion: TitleDeletion }>
  }
}
const cachedSessionResults = new Map<string, SessionList>()

const listeners = createListenerSet()
export const subscribeAiVaultSessionResults = listeners.subscribe
type DeletionListener = (
  matches: (session: AiVaultSession) => boolean,
  deletion: TitleDeletion
) => void
const deletionListeners = new Set<DeletionListener>()
const siblingDeletions = chatDeletionChannel(dropSession)
const snapshots = new Map<ExecutionHostId, readonly AiVaultSession[]>()
const NO_SESSIONS: readonly AiVaultSession[] = []

export function observeAiVaultChatDeletions(): () => void {
  siblingDeletions.listen()
  return siblingDeletions.close
}

export function subscribeAiVaultSessionDeletions(listener: DeletionListener): () => void {
  siblingDeletions.listen()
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

export function cacheAiVaultSessionResult(args: SessionResultUpdate): void {
  const { executionHostScope: host, result } = args
  if (result.cancelled) {
    return
  }
  siblingDeletions.listen()
  const previous = cachedSessionResults.get(args.key)
  acknowledgeDeletions(args)
  cachedSessionResults.delete(args.key)
  const refresh = titleReadScope(args, previous)
  const reconcile = titleReconciler(args, previous, args.replaceHostEntries, cachedSessionResults)
  const entry: SessionList = {
    removed:
      previous?.removed && (!result.fingerprint || unavailableTitleHosts(args).partial)
        ? previous.removed
        : undefined,
    executionHostScope: host,
    limit: args.limit,
    result,
    titleSessions: supersedeTitles(args, previous, refresh, reconcile),
    refresh,
    stale: false
  }
  rememberTitleScans(entry, previous, args.replaceHostEntries, reconcile)
  cachedSessionResults.set(args.key, entry)
  while (cachedSessionResults.size > MAX_CACHED_SESSION_SCOPES) {
    const oldestKey = cachedSessionResults.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    cachedSessionResults.delete(oldestKey)
  }
  publishSessionResults()
}

// A clean rescan confirms deletions in every covered scope, so an identical recreation can return.
function acknowledgeDeletions(args: SessionResultUpdate): void {
  const { result } = args
  if (!result.remoteScanIds || !completeList(args) || originalTitleSlots.has(result)) {
    return
  }
  const { unavailable } = unavailableTitleHosts(args)
  const scope =
    args.scopeOnly && args.scopePaths.length
      ? createAiVaultScopeCwdMatcher(args.scopePaths.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT))
      : undefined
  for (const entry of cachedSessionResults.values()) {
    if (!entry.removed) {
      continue
    }
    for (const [id, { slot, deletion }] of entry.removed.rows) {
      const host = slot.executionHostId
      if (
        result.remoteScanIds[host] !== undefined &&
        !beforeDeletion(deletion, result.remoteScanIds[host]) &&
        !unavailable(host) &&
        !hasNewerScan(entry, result, host) &&
        (!scope || aiVaultSessionInScope(scope, slot))
      ) {
        entry.removed.rows.delete(id)
      }
    }
    if (!entry.removed.rows.size) {
      entry.removed = undefined
    }
  }
}

function supersedeTitles(
  args: SessionResultUpdate,
  previous: CachedSessionResult | undefined,
  refresh: readonly string[] | undefined,
  reconcile: (host: ExecutionHostId) => boolean
): readonly TitleSlot[] | undefined {
  const { executionHostScope: host, result, replaceHostEntries: force } = args
  const { partial, unavailable } = unavailableTitleHosts(args)
  const complete = completeList(args)
  const scope = args.scopeOnly ? args.scopePaths : refresh
  const paths = scope?.length ? scope : undefined
  const entries: CachedSessionResult[] = []
  for (const entry of cachedSessionResults.values()) {
    // History must rescan sibling scopes even when a partial reply preserves their titles.
    if (force && entry.executionHostScope === host) {
      entry.incomplete = true
    }
    if (!entry.stale && (host === 'all' || titleSessionsForHost(entry, host))) {
      entries.push(entry)
    }
  }
  if (host !== 'all') {
    if (previous && protectsTitle(previous, result, host)) {
      return previous.titleSessions ?? previous.result.sessions
    }
    if (!result.sessions.length && partial) {
      return previous && titleSessionsForHost(previous, host)
    }
    if (
      force &&
      !paths &&
      complete &&
      !partial &&
      !(previous && hasNewerScan(previous, result, host)) &&
      !entries.some((entry) => hasNewerScan(entry, result, host))
    ) {
      markAiVaultSessionResultsStale(host, 'rescan')
      return originalTitleSlots.get(result)
    }
  }

  const sessions =
    host === 'local' || (force && !result.remoteScanIds)
      ? (originalTitleSlots.get(result) ?? result.sessions)
      : incomingTitles(result, previous, entries)
  const filtered = sessions === result.sessions ? undefined : sessions
  const prior = previous?.stale ? undefined : previous
  if (!prior && !entries.length) {
    return filtered
  }
  const chats = indexTitleSlots(sessions, host)
  const local = paths && createAiVaultScopeCwdMatcher(paths)
  const remote =
    paths && paths.length > AI_VAULT_SCOPE_PATHS_MAX_COUNT
      ? createAiVaultScopeCwdMatcher(paths.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT))
      : local
  const inScope = (session: TitleSlot) => {
    const match = session.executionHostId === 'local' ? local : remote
    return match && aiVaultSessionInScope(match, session)
  }

  // A scoped request may have reused a full list. Keep uncovered titles it alone held.
  const scoped = args.scopeOnly && paths
  const carry = uncoveredTitles(prior, result, chats, unavailable, scoped ? inScope : undefined)

  const retain = (slot: TitleSlot, entry: CachedSessionResult): TitleSlot => {
    const id = slot.executionHostId
    if (
      (host !== 'all' && host !== id) ||
      protectsTitle(entry, result, id, slot) ||
      (previous && protectsTitle(previous, result, id, slot))
    ) {
      return slot
    }
    const rows = chats.get(id)
    // A remote can return no rows after its last chat is deleted. Its receipt distinguishes
    // that successful empty scan from a host omitted from the merged request.
    const scan = result.remoteScanIds?.[id]
    const scanned = id === 'local' || id === host || rows !== undefined || scan !== undefined
    const covered = refresh && complete && !unavailable(id) && scanned && reconcile(id)
    if (force && covered && paths && inScope(slot)) {
      return retireTitle(slot)
    }
    if (!('id' in slot)) {
      return slot
    }
    const chat = slot.structuredSession
    const next = chat && rows?.get(chat.sessionId)
    if (!next) {
      const replace = force || args.limit === 'unlimited' || borrowedTitle(entry, slot)
      return replace && covered && (!paths || inScope(slot)) ? retireTitle(slot) : slot
    }
    // Preserve equal titles in place so switching scopes cannot reorder ties.
    return (id !== 'local' && next.hostPairingRevision !== slot.hostPairingRevision) ||
      sameTitle(next, slot)
      ? slot
      : retireTitle(slot, !force && sameSource(next, slot))
  }
  pruneTitles(entries, retain, carry)
  const kept = [...carry.values()].flatMap((rows) => [...rows.values()])
  return kept.length ? [...sessions, ...kept] : filtered
}

function uncoveredTitles(
  prior: CachedSessionResult | undefined,
  result: AiVaultListResult,
  chats: TitleChats,
  keepMissing: (host: ExecutionHostId) => boolean,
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
    if (
      keepMissing(id) ||
      protectsTitle(prior, result, id, session) ||
      (inScope && !inScope(session))
    ) {
      indexTitleChat(carry, session)
    }
  }
  return carry
}

function pruneTitles(
  entries: CachedSessionResult[],
  retain: (session: TitleSlot, entry: CachedSessionResult) => TitleSlot,
  carry: TitleChats
): void {
  for (const entry of entries) {
    entry.observedTitles = entry.observedTitles?.filter((row) => retain(row, entry) === row)
    const titles = entry.titleSessions ?? entry.result.sessions
    const counts = carry.size ? new Map<ExecutionHostId, number>() : undefined
    let remaining: TitleSlot[] | undefined
    for (let i = 0; i < titles.length; i++) {
      const slot = titles[i]
      const session = retain(slot, entry)
      if (session !== slot) {
        remaining ??= titles.slice(0, i)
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

/** Reconnecting can return the very same pre-delete snapshot as a full response. */
export function filterDeletedAiVaultSessions(
  key: string,
  result: AiVaultListResult,
  deleted: readonly TitleDeletion[],
  atDispatch = recentTitleDeletions(),
  force = false
): AiVaultListResult {
  observeTitleReply(result, deleted, atDispatch, force)
  const removed = cachedSessionResults.get(key)?.removed
  const rows = removed && removed.fingerprint === result.fingerprint ? removed.rows : undefined
  const retired = result.retiredRemoteRows
  if (!retired?.length && !rows && !deleted.length && !atDispatch.length) {
    return result
  }
  const isRemovalReplay = (row: AiVaultSession) => {
    const prior = rows?.get(row.id)
    if (!prior || prior.pairingRevision !== row.hostPairingRevision) {
      return false
    }
    // A recreated chat can have the identical fingerprint. Only a clean,
    // forced scan that started after deletion can override that snapshot.
    const scan = result.remoteScanIds?.[row.executionHostId]
    return (
      !force ||
      result.issues.length > 0 ||
      result.wslReaderPreparing ||
      scan === undefined ||
      beforeDeletion(prior.deletion, scan)
    )
  }
  const sessions = result.sessions.filter(
    (row) =>
      !isRemovalReplay(row) &&
      !deleted.some((item) => item.matches(row)) &&
      !predatesDeletion(result, row, atDispatch)
  )
  if (!retired?.length && sessions.length === result.sessions.length) {
    return result
  }
  return preserveTitleRanks(result, sessions)
}

/** Drops a deleted session from every kept list, so no scope paints it while it rescans. */
export function forgetAiVaultSessionResult(
  sessionId: string | undefined,
  chat?: DeletedChat
): void {
  dropSession(sessionId, chat, true)
  if (chat) {
    siblingDeletions.send(chat, { historyRowId: sessionId })
  }
}

function dropSession(id: string | undefined, chat: DeletedChat | undefined, persist: boolean) {
  const matches = chat ? matchDeletedChat(chat, id) : (session: AiVaultSession) => session.id === id
  const deletion = rememberDeletedTitle(matches, chat?.hostId)
  for (const entry of cachedSessionResults.values()) {
    entry.observedTitles = entry.observedTitles?.filter((row) => !matches(row))
    const titles = entry.titleSessions ?? entry.result.sessions
    entry.titleSessions = titles.map((slot) =>
      'id' in slot && matches(slot) ? retireTitle(slot) : slot
    )
    const sessions = entry.result.sessions.filter((session) => {
      if (!matches(session)) {
        return true
      }
      const { fingerprint } = entry.result
      if (fingerprint && entry.removed?.fingerprint !== fingerprint) {
        entry.removed = { fingerprint, rows: new Map() }
      }
      entry.removed?.rows.set(session.id, {
        slot: retireTitle(session),
        pairingRevision: session.hostPairingRevision,
        deletion
      })
      return false
    })
    if (sessions.length !== entry.result.sessions.length) {
      entry.result = afterAiVaultSessionRemoval(entry.result, sessions)
      entry.incomplete = true
    }
  }
  deletionListeners.forEach((listener) => listener(matches, deletion))
  publishSessionResults()
  if (persist) {
    void forgetSavedAiVaultSession(matches)
  }
}
