import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import type { AiVaultSessionDepth } from '../../../shared/ai-vault/scanning/ai-vault-session-depth'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'

// The WSL rows of the last scan whose WSL roots a confirmed running list named, per scope key.
// Map order is recency: the oldest scope is evicted past the cap, so retired scopes don't pile up.
const lastConfirmedWslSessions = new Map<string, AiVaultSession[]>()

type ConfirmedPage = {
  ids: string[]
  latestCount: number
  homes: readonly string[]
  latestHomes: readonly string[]
  rows: { session: AiVaultSession; overlapsThrough: number }[]
  sealed: boolean
}

// Pending scans separate consecutive runs of confirmations in start order.
type PendingScan = { following?: ConfirmedPage }

type ActiveScope = {
  started: number
  confirmed: number
  latestCacheable: number
  pending: PendingScan[]
  prefix?: ConfirmedPage
  rows: AiVaultSession[]
}

// Keep one shared snapshot per in-flight scope so eviction cannot shrink a pending reply.
const activeScopes = new Map<string, ActiveScope>()

export function beginAiVaultWslSessionScan(scopeKey: string, depth: AiVaultSessionDepth) {
  const scope: ActiveScope = activeScopes.get(scopeKey) ?? {
    started: 0,
    confirmed: 0,
    latestCacheable: 0,
    pending: [],
    rows: lastConfirmedWslSessions.get(scopeKey) ?? []
  }
  activeScopes.set(scopeKey, scope)
  const order = ++scope.started
  const confirmedAtStart = scope.confirmed
  const hadFallback = lastConfirmedWslSessions.has(scopeKey)
  const scan: PendingScan = {}
  scope.pending.push(scan)
  let page: ConfirmedPage | undefined
  let pinnedOnly = false
  return {
    get canPublishList() {
      return !pinnedOnly
    },
    get singleOverlap() {
      return scope.started === 2
    },
    get superseded() {
      return order < scope.latestCacheable
    },
    apply(result: AiVaultListResult, wslHomes: readonly string[] | null, cacheable: boolean) {
      if (wslHomes !== null) {
        if (cacheable) {
          scope.latestCacheable = Math.max(scope.latestCacheable, order)
        }
        const rows = result.sessions.filter(isWslSession)
        if (scope.pending.length === 1 && !scope.prefix && !scan.following) {
          rememberConfirmedWslSessions(scopeKey, rows)
          return result
        }
        const count = result.sessions.length
        const scopedExtras = depth !== 'unlimited' && count > depth
        page = {
          ids: wslHomes.length ? result.sessions.map((row) => row.id) : [],
          latestCount: scopedExtras ? 0 : count,
          homes: wslHomes,
          latestHomes: wslHomes,
          rows: rows.map((session) => ({ session, overlapsThrough: scope.started })),
          sealed: count !== depth || wslHomes.length === 0
        }
        return result
      }
      const cached = lastConfirmedWslSessions.has(scopeKey)
      if (!cached && !hadFallback && confirmedAtStart === scope.confirmed) {
        return result
      }
      if (cached && cacheable && order >= scope.confirmed) {
        rememberConfirmedWslSessions(scopeKey, scope.rows)
      }
      const carried = carryOverUnconfirmedWslSessions(result, scope.rows)
      pinnedOnly = !cached && carried !== result
      return carried
    },
    finish() {
      settle(scope, scan, page)
      if (page) {
        publishConfirmedRows(scopeKey, scope, order)
      }
      if (scope.pending.length === 0 && activeScopes.get(scopeKey) === scope) {
        activeScopes.delete(scopeKey)
      }
    }
  }
}

// Fold adjacent completed scans, retaining at most one page per gap between in-flight scans.
function settle(scope: ActiveScope, scan: PendingScan, page?: ConfirmedPage): void {
  const index = scope.pending.indexOf(scan)
  const previous = scope.pending[index - 1]
  const before = previous ? previous.following : scope.prefix
  const merged = mergePages(mergePages(before, page), scan.following)
  if (previous) {
    previous.following = merged
  } else {
    scope.prefix = merged
  }
  scope.pending.splice(index, 1)
}

function mergePages(
  older: ConfirmedPage | undefined,
  newer: ConfirmedPage | undefined
): ConfirmedPage | undefined {
  if (!older || !newer || newer.sealed) {
    return newer ?? older
  }
  // Only a capped prefix in the same scan order can use the deeper tail.
  if (
    older.latestCount <= newer.ids.length ||
    older.latestHomes.some((home) => !newer.homes.includes(home)) ||
    newer.ids.some((id, index) => id !== older.ids[index])
  ) {
    return { ...newer, sealed: true }
  }
  // Retain both boundaries so joining adjacent runs is independent of completion order.
  return {
    ...older,
    latestCount: newer.latestCount,
    latestHomes: newer.latestHomes,
    rows: [...newer.rows, ...older.rows.slice(newer.rows.length)]
  }
}

function publishConfirmedRows(scopeKey: string, scope: ActiveScope, order: number): void {
  let snapshot = scope.prefix
  for (const scan of scope.pending) {
    snapshot = mergePages(snapshot, scan.following)
  }
  const promote = order > scope.confirmed || scope.rows.length === 0
  scope.confirmed = Math.max(scope.confirmed, order)
  // Keep a contiguous prefix from scans that overlapped the latest confirmation directly.
  scope.rows = []
  for (const row of snapshot?.rows ?? []) {
    if (row.overlapsThrough < scope.confirmed) {
      break
    }
    scope.rows.push(row.session)
  }
  rememberConfirmedWslSessions(scopeKey, scope.rows, promote)
}

/** Scopes kept: the active one plus a few recently switched away from, for switching back. */
export const AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT = 4

function rememberConfirmedWslSessions(
  scopeKey: string,
  sessions: AiVaultSession[],
  promote = true
): void {
  // An older completion can correct a retained snapshot without reviving or promoting it.
  if (!promote && !lastConfirmedWslSessions.has(scopeKey)) {
    return
  }
  if (promote || sessions.length === 0) {
    lastConfirmedWslSessions.delete(scopeKey)
  }
  // A confirmed scan with no WSL rows has nothing to carry; don't spend a slot on it.
  if (sessions.length === 0) {
    return
  }
  lastConfirmedWslSessions.set(scopeKey, sessions)
  for (const oldest of lastConfirmedWslSessions.keys()) {
    if (lastConfirmedWslSessions.size <= AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT) {
      break
    }
    lastConfirmedWslSessions.delete(oldest)
  }
}

const isWslSession = (session: AiVaultSession): boolean => isWslUncPath(session.filePath)

/**
 * A failed running-list probe says nothing about WSL: keep the last confirmed WSL rows, marked
 * partial, rather than letting every WSL session vanish until the probe recovers.
 */
function carryOverUnconfirmedWslSessions(
  result: AiVaultListResult,
  confirmed: AiVaultSession[]
): AiVaultListResult {
  const present = new Set(result.sessions.map((session) => session.id))
  const carried = confirmed.filter((session) => !present.has(session.id))
  if (carried.length === 0) {
    return result
  }
  return {
    ...result,
    sessions: [...result.sessions, ...carried].sort((a, b) =>
      b.modifiedAt.localeCompare(a.modifiedAt)
    ),
    issues: [
      ...result.issues,
      {
        agent: carried[0]?.agent ?? 'codex',
        kind: 'notice',
        path: '',
        ...aiVaultScanIssueText('wslSessionsFromLastScan')
      }
    ]
  }
}

export function resetAiVaultWslSessionCarryover(): void {
  activeScopes.clear()
  lastConfirmedWslSessions.clear()
}
