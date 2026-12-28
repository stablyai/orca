import {
  AI_VAULT_HOST_LEG_CACHE_TTL_MS,
  afterAiVaultSessionRemoval,
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
  type AiVaultListResult,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  normalizeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import {
  compareTitleOrder,
  sameTitleOrder,
  hasNewerScan,
  protectsTitle,
  recordTitles,
  titleObservation,
  titleCoverage,
  nextTitleScan,
  titleOrder,
  type TitleOrder,
  type TitleScan
} from './ai-vault-title-order'
import { AI_VAULT_SESSION_LIMIT_STEP, type AiVaultSessionLimit } from './ai-vault-session-limit'

// A retired title still occupies its host's rank until a rescan replaces that scope.
type TitleRank = Pick<AiVaultSession, 'executionHostId' | 'cwd' | 'cwdAliases' | 'filePath'>
export type TitleSlot = AiVaultSession | (TitleRank & { listed?: boolean })

export function retireTitle(slot: TitleSlot, listed = false): TitleSlot {
  const { executionHostId, cwd, cwdAliases, filePath } = slot
  return { executionHostId, cwd, cwdAliases, filePath, listed }
}

export type CachedSessionResult = {
  executionHostScope: ExecutionHostScope
  limit: AiVaultSessionLimit
  result: AiVaultListResult
  /** Outdated by a rescan or a chat link change: shown while refreshing, never reused as current. */
  stale: boolean
  /** Only a complete read can rule out absent rows. [] denotes the whole host. */
  refresh?: readonly string[]
  /** Failed and truncated replies cannot undo the last confirmed absence. */
  scans?: Partial<Record<ExecutionHostId, TitleScan>>
  /** A deletion or partial refresh leaves other titles valid, but the list needs a rescan. */
  incomplete?: boolean
  /** A partial scan can supersede some titles without changing the list History reads. */
  titleSessions?: readonly TitleSlot[]
  /** Earlier hits outside the current slice can confirm another scope, never add a result here. */
  observedTitles?: AiVaultSession[]
  /** A rescan of one host supersedes only its titles in an older combined list. */
  rescannedHosts?: Set<ExecutionHostId>
}

// A carried title must have occupied a searchable slot in its original list.
export function countTitleSlot(counts: Map<ExecutionHostId, number>, slot: TitleSlot): boolean {
  const host = slot.executionHostId
  const count = (counts.get(host) ?? 0) + 1
  counts.set(host, count)
  return count <= AI_VAULT_SESSION_LIMIT_STEP
}

export type TitleChats = Map<ExecutionHostId, Map<string, AiVaultSession>>

export function indexTitleChat(chats: TitleChats, session: AiVaultSession): void {
  const { executionHostId: id, structuredSession: chat } = session
  let rows = chats.get(id)
  if (!rows) {
    rows = new Map()
    chats.set(id, rows)
  }
  if (chat) {
    rows.set(chat.sessionId, session)
  }
}

export function indexTitleSlots(slots: readonly TitleSlot[], host: ExecutionHostScope): TitleChats {
  const chats: TitleChats = new Map()
  for (const slot of slots) {
    if ('id' in slot && (host === 'all' || slot.executionHostId === host)) {
      indexTitleChat(chats, slot)
    }
  }
  return chats
}

export function sameTitle(a: AiVaultSession, b: AiVaultSession): boolean {
  return a.title === b.title && sameSource(a, b)
}

export function sameSource(a: AiVaultSession, b: AiVaultSession): boolean {
  return (
    a.id === b.id &&
    a.cwd === b.cwd &&
    a.agent === b.agent &&
    a.structuredSession?.agent === b.structuredSession?.agent &&
    a.structuredSession?.workspaceId === b.structuredSession?.workspaceId
  )
}

// History omits deleted rows, but replaying the same list must not promote its 251st title.
export const originalTitleSlots = new WeakMap<AiVaultListResult, TitleSlot[]>()

/** Restore rank only. Main omits deleted remote rows before IPC, and this
 * window may drop more while the request is in flight. */
export function preserveTitleRanks(
  result: AiVaultListResult,
  sessions: AiVaultSession[]
): AiVaultListResult {
  const filtered = { ...afterAiVaultSessionRemoval(result, sessions), retiredRemoteRows: undefined }
  const kept = new Set(sessions)
  const slots: TitleSlot[] = []
  let next = 0
  const retired = result.retiredRemoteRows
  function restoreMissing(): void {
    while (retired?.[next]?.index === slots.length) {
      slots.push({ executionHostId: retired[next++].executionHostId, cwd: null, filePath: '' })
    }
  }
  for (const row of result.sessions) {
    restoreMissing()
    slots.push(kept.has(row) ? row : retireTitle(row))
  }
  restoreMissing()
  originalTitleSlots.set(filtered, slots)
  return filtered
}

export function completeList({
  result,
  limit
}: Pick<CachedSessionResult, 'result' | 'limit'>): boolean {
  return limit === 'unlimited' || result.sessions.length + (result.hiddenRowCount ?? 0) < limit
}

export function unavailableTitleHosts({
  executionHostScope: host,
  result
}: Pick<CachedSessionResult, 'executionHostScope' | 'result'>) {
  const failed = new Set<ExecutionHostScope>()
  if (result.wslReaderPreparing) {
    failed.add(host === 'all' ? 'local' : host)
  }
  for (const issue of result.issues) {
    if (issue.kind !== 'notice' && issue.messageCode !== 'scopePathsTruncated') {
      failed.add(host === 'all' ? (issue.executionHostId ?? host) : host)
    }
  }
  // Runtime discovery can fail independently of local and already enumerated hosts.
  const scanned = failed.has('all')
    ? new Set([
        'local',
        ...Object.keys(result.remoteScanIds ?? {}),
        ...result.sessions.map((row) => row.executionHostId)
      ])
    : undefined
  return {
    partial: failed.size > 0,
    unavailable: (id: ExecutionHostId) => failed.has(id) || !!(scanned && !scanned.has(id))
  }
}

function isHostId(key: string): key is ExecutionHostId {
  return normalizeExecutionHostId(key) === key
}

export type SessionResultUpdate = Pick<
  CachedSessionResult,
  'executionHostScope' | 'limit' | 'result'
> & {
  key: string
  scopePaths: readonly string[]
  scopeOnly?: boolean
  replaceHostEntries: boolean
}

// The global pass caps candidate files *before* it drops internal threads.
// A short page can end borrowed observations only within the paths actually walked.
export function titleReadScope(
  args: SessionResultUpdate,
  previous: CachedSessionResult | undefined
): readonly string[] | undefined {
  const { replaceHostEntries, scopeOnly, scopePaths, limit, result } = args
  if (replaceHostEntries) {
    return scopeOnly ? scopePaths : []
  }
  if (!result.remoteScanIds) {
    return previous?.refresh
  }
  if (limit === 'unlimited' && !scopeOnly) {
    return []
  }
  return scopePaths.length ? scopePaths : undefined
}

// An all-host reply can advance one host while replaying an older list for another.
export function rememberTitleScans(
  entry: CachedSessionResult,
  previous: CachedSessionResult | undefined,
  force: boolean,
  reconcile: (host: ExecutionHostId) => boolean
): void {
  const { remoteScanIds } = entry.result
  if (!remoteScanIds && !previous?.scans) {
    return
  }
  recordTitles(entry.result)
  const retain = new Set<ExecutionHostId>()
  const { unavailable } = unavailableTitleHosts(entry)
  const complete = completeList(entry)
  for (const host of Object.keys(remoteScanIds ?? {}).filter(isHostId)) {
    const order = titleOrder(entry.result, host)
    if (!order) {
      continue
    }
    latestRemoteScan = Math.max(latestRemoteScan, order.request)
    // An empty error response has a request number but provides no new data for this host.
    if (unavailable(host) && !entry.result.sessions.some((row) => row.executionHostId === host)) {
      continue
    }
    entry.scans ??= {}
    entry.scans[host] = nextTitleScan(order, host, previous, {
      partial: unavailable(host),
      complete: complete && reconcile(host),
      force,
      entry
    })
  }
  if (!previous?.scans || previous.stale) {
    return
  }
  for (const host of Object.keys(previous.scans).filter(isHostId)) {
    const prior = previous.scans[host]
    if (!prior || previous.rescannedHosts?.has(host)) {
      continue
    }
    const missing = !entry.scans?.[host] && unavailable(host)
    if (missing || hasNewerScan(previous, entry.result, host)) {
      entry.scans ??= {}
      entry.scans[host] = prior
      if (missing || protectsTitle(previous, entry.result, host)) {
        retain.add(host)
      }
    }
  }
  if (retain.size && entry.executionHostScope === 'all') {
    const current = entry.titleSessions ?? entry.result.sessions
    const prior = previous.titleSessions ?? previous.result.sessions
    entry.titleSessions = [
      ...current.filter((slot) => !retain.has(slot.executionHostId)),
      ...prior.filter((slot) => retain.has(slot.executionHostId))
    ]
  }
  keepObservedTitles(entry, previous)
}

function keepObservedTitles(entry: CachedSessionResult, previous: CachedSessionResult): void {
  const slots = entry.titleSessions ?? entry.result.sessions
  const prior = previous.titleSessions ?? previous.result.sessions
  let current: TitleChats | undefined
  for (const rows of [prior, previous.observedTitles ?? []]) {
    for (const row of rows) {
      const host = row.executionHostId
      const through = entry.scans?.[host]?.completeThrough
      if (
        through !== undefined &&
        sameTitleOrder(through, previous.scans?.[host]?.completeThrough) &&
        'id' in row &&
        row.structuredSession &&
        !(current ??= indexTitleSlots(slots, 'all')).get(host)?.has(row.structuredSession.sessionId)
      ) {
        entry.observedTitles ??= []
        entry.observedTitles.push(row)
      }
    }
  }
}

type Projection = {
  titles: TitleChats
  coversMissing: (session: AiVaultSession, scan?: TitleOrder, borrowed?: boolean) => boolean
}

function projection(entry: CachedSessionResult, sameKey: boolean): Projection {
  // A confirmed hit below the full list's search cutoff still counts in a narrower list.
  const slots = entry.titleSessions ?? entry.result.sessions
  const titles = indexTitleSlots(
    entry.observedTitles ? slots.concat(entry.observedTitles) : slots,
    'all'
  )
  if (sameKey) {
    // Replaying a deeper slice of the same scan can expose rows the previous slice never saw.
    const seen = indexTitleSlots(entry.result.sessions, 'all')
    return {
      titles,
      coversMissing: ({ executionHostId, structuredSession }, scan) => {
        // A retired slot describes this list's original scan. It cannot veto a
        // newer observation borrowed from below another list's search cutoff.
        const original = titleOrder(entry.result, executionHostId)
        return (
          (scan === undefined ||
            original === undefined ||
            compareTitleOrder(original, scan) >= 0) &&
          !!structuredSession &&
          !!seen.get(executionHostId)?.has(structuredSession.sessionId)
        )
      }
    }
  }
  const scope = entry.refresh
  const { unavailable } = unavailableTitleHosts(entry)
  const match = scope?.length
    ? createAiVaultScopeCwdMatcher(scope.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT))
    : undefined
  const coversMissing = (session: AiVaultSession, scan?: TitleOrder, borrowed = false) => {
    const id = session.executionHostId
    const inside = !!scope && (!match || aiVaultSessionInScope(match, session))
    const through = titleCoverage(entry.scans?.[id], inside, borrowed)
    return scan !== undefined
      ? through !== undefined && compareTitleOrder(scan, through) <= 0
      : inside && !entry.scans && !unavailable(id) && completeList(entry)
  }
  return { titles, coversMissing }
}

function newerProjections(
  host: ExecutionHostId,
  result: AiVaultListResult,
  previous: CachedSessionResult | undefined,
  entries: Map<CachedSessionResult, Projection | undefined>
): Projection[] {
  const scan = titleOrder(result, host)
  const newer: { order: TitleOrder; view: Projection }[] = []
  for (const [entry, cached] of entries) {
    if (
      entry.stale ||
      entry.rescannedHosts?.has(host) ||
      (entry.executionHostScope !== 'all' && entry.executionHostScope !== host)
    ) {
      continue
    }
    const other = entry.scans?.[host]?.order
    let order: TitleOrder
    if (scan !== undefined && other !== undefined) {
      const relative = compareTitleOrder(other, scan)
      if (relative < 0 || (relative === 0 && entry !== previous)) {
        continue
      }
      order = other
    } else if (
      result.fingerprint &&
      result.fingerprint === previous?.result.fingerprint &&
      result.scannedAt === previous.result.scannedAt &&
      entry.result.scannedAt > result.scannedAt
    ) {
      // Older, unversioned single-host responses identify a replay by fingerprint and scan time.
      order = { request: Date.parse(entry.result.scannedAt) }
    } else {
      continue
    }
    const view = cached ?? projection(entry, entry === previous)
    entries.set(entry, view)
    newer.push({ order, view })
  }
  return newer.sort((a, b) => compareTitleOrder(b.order, a.order)).map(({ view }) => view)
}

function currentTitle(
  session: AiVaultSession,
  newer: Projection[],
  scan?: TitleOrder
): AiVaultSession | undefined {
  const chat = session.structuredSession
  if (!chat || !newer.length) {
    return session
  }
  const missing: Projection[] = []
  let best = session
  let observed = scan
  for (const source of newer) {
    const current = source.titles.get(session.executionHostId)?.get(chat.sessionId)
    if (!current) {
      missing.push(source)
      continue
    }
    if (session.hostPairingRevision !== current.hostPairingRevision) {
      continue
    }
    const id = titleObservation(current)
    if (id === undefined || observed === undefined) {
      best = current
      break
    }
    if (compareTitleOrder(id, observed) >= 0) {
      best = current
      observed = id
    }
  }
  // A newer truncated list may carry an older complete scan. Compare that
  // absence with the newest observation of this chat, not the host's last reply.
  // A matching observation does not turn this list's own live row into a borrowed one.
  if (
    sameTitle(session, best) &&
    !missing.some((source) => source.coversMissing(session, observed))
  ) {
    // Keep the later order as well: a late older refresh must not retire this hit.
    if (scan && best !== session) {
      scan.confirmed ??= new WeakSet()
      scan.confirmed.add(best)
    }
    return best
  }
  // Borrow by reference so eviction of the newer scope cannot bring the old title back.
  return sameSource(session, best) &&
    !missing.some((source) => source.coversMissing(session, observed, true))
    ? best
    : undefined
}

export type TitleDeletion = {
  host?: ExecutionHostId
  freshFrom?: number
  through: number
  pending: number
  expiresAt: number
  matches: (session: AiVaultSession) => boolean
}
let latestRemoteScan = 0
const deletedTitles = new Set<TitleDeletion>()

// Capture at dispatch: a slow neighbour can delay an already cached host past expiry.
export function recentTitleDeletions(): readonly TitleDeletion[] {
  const now = Date.now()
  for (const item of deletedTitles) {
    if (!item.pending && item.expiresAt <= now) {
      deletedTitles.delete(item)
    }
  }
  return [...deletedTitles]
}

function retainDeletion(item: TitleDeletion, through: number): void {
  item.through = Math.max(item.through, through)
  item.expiresAt = Math.max(item.expiresAt, Date.now() + AI_VAULT_HOST_LEG_CACHE_TTL_MS)
  deletedTitles.add(item)
}

export function rememberDeletedTitle(
  matches: TitleDeletion['matches'],
  host?: ExecutionHostId
): TitleDeletion {
  // Another window's outstanding RPC starts its cache TTL only when it returns.
  const outstanding = host && host !== 'local' ? AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS : 0
  const expiresAt = Date.now() + outstanding + AI_VAULT_HOST_LEG_CACHE_TTL_MS
  const item = { host, matches, through: latestRemoteScan, pending: 0, expiresAt }
  retainDeletion(item, latestRemoteScan)
  return item
}

// A list survives unmount and may have cached a host leg before reporting any IDs.
export function observeTitleReply(
  result: AiVaultListResult,
  deleted: readonly TitleDeletion[],
  atDispatch: readonly TitleDeletion[],
  force: boolean
): void {
  let through = result.remoteScanThrough ?? 0
  for (const id of Object.values(result.remoteScanIds ?? {})) {
    through = Math.max(through, id ?? 0)
  }
  latestRemoteScan = Math.max(latestRemoteScan, through)
  for (const item of deleted) {
    retainDeletion(
      item,
      (item.host && result.remoteScanIds?.[item.host]) ?? result.remoteScanThrough ?? 0
    )
  }
  for (const item of atDispatch) {
    if (result.remoteScanBefore !== undefined) {
      const first = result.remoteScanBefore + 1
      item.freshFrom = Math.min(item.freshFrom ?? first, first)
    } else if (force && item.host && item.freshFrom === undefined) {
      item.freshFrom = result.remoteScanIds?.[item.host]
    }
  }
}

export function beforeDeletion(item: TitleDeletion, scan: number): boolean {
  if (item.freshFrom !== undefined) {
    return scan < item.freshFrom
  }
  return item.pending > 0 || scan <= item.through
}

export function predatesDeletion(
  result: AiVaultListResult,
  row: AiVaultSession,
  deletions: readonly TitleDeletion[]
): boolean {
  const scan = result.remoteScanIds?.[row.executionHostId]
  if (scan === undefined) {
    return false
  }
  const replay = deletions.find((item) => beforeDeletion(item, scan) && item.matches(row))
  if (replay) {
    // The combined result has its own TTL, starting when the slowest leg returns.
    retainDeletion(replay, scan)
  }
  return !!replay
}

/** Reconcile title search only. History and its conditional requests retain the exact reply. */
export function incomingTitles(
  result: AiVaultListResult,
  previous: CachedSessionResult | undefined,
  cached: Iterable<CachedSessionResult>
): TitleSlot[] {
  const slots = originalTitleSlots.get(result) ?? result.sessions
  if (!result.remoteScanIds && !result.fingerprint) {
    return slots
  }
  const entries = new Map<CachedSessionResult, Projection | undefined>()
  for (const entry of cached) {
    entries.set(entry, undefined)
  }
  if (previous?.titleSessions || previous?.scans) {
    entries.set(previous, undefined)
  }
  const byHost = new Map<ExecutionHostId, Projection[]>()
  let projected: TitleSlot[] | undefined
  for (let i = 0; i < slots.length; i++) {
    const session = slots[i]
    if (!('id' in session)) {
      projected?.push(session)
      continue
    }
    const host = session.executionHostId
    let row: AiVaultSession | undefined = session
    if (host !== 'local' && session.structuredSession) {
      let newer = byHost.get(host)
      if (!newer) {
        newer = newerProjections(host, result, previous, entries)
        byHost.set(host, newer)
      }
      row = currentTitle(session, newer, titleOrder(result, host))
    }
    if (row !== session) {
      projected ??= slots.slice(0, i)
    }
    projected?.push(row ?? retireTitle(session))
  }
  return projected ?? slots
}
