import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import {
  aiVaultSessionDepthCovers,
  type AiVaultSessionDepth
} from '../../../shared/ai-vault/scanning/ai-vault-session-depth'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'

// The WSL rows of the last scan whose WSL roots a confirmed running list named, per scope key.
// Map order is recency: the oldest scope is evicted past the cap, so retired scopes don't pile up.
const lastConfirmedWslSessions = new Map<string, AiVaultSession[]>()

type ActiveScope = {
  started: number
  confirmed: number
  pending: number
  coverage?: { depth: AiVaultSessionDepth; count: number; homes: readonly string[] }
  rows: AiVaultSession[]
}

// Keep one shared snapshot per in-flight scope so eviction cannot shrink a pending reply.
const activeScopes = new Map<string, ActiveScope>()

export function beginAiVaultWslSessionScan(scopeKey: string, depth: AiVaultSessionDepth) {
  const scope: ActiveScope = activeScopes.get(scopeKey) ?? {
    started: 0,
    confirmed: 0,
    pending: 0,
    rows: lastConfirmedWslSessions.get(scopeKey) ?? []
  }
  activeScopes.set(scopeKey, scope)
  const order = ++scope.started
  const confirmedAtStart = scope.confirmed
  const hadFallback = lastConfirmedWslSessions.has(scopeKey)
  scope.pending++
  return {
    get superseded() {
      return order < scope.confirmed
    },
    apply(result: AiVaultListResult, wslHomes: readonly string[] | null, canPromote: boolean) {
      if (wslHomes !== null) {
        recordConfirmation(scopeKey, scope, order, depth, result.sessions, wslHomes)
        return result
      }
      const cached = lastConfirmedWslSessions.has(scopeKey)
      if (!cached && !hadFallback && confirmedAtStart === scope.confirmed) {
        return result
      }
      if (cached && canPromote && order >= scope.confirmed) {
        rememberConfirmedWslSessions(scopeKey, scope.rows)
      }
      return carryOverUnconfirmedWslSessions(result, scope.rows)
    },
    finish() {
      if (--scope.pending === 0 && activeScopes.get(scopeKey) === scope) {
        activeScopes.delete(scopeKey)
      }
    }
  }
}

function recordConfirmation(
  scopeKey: string,
  scope: ActiveScope,
  order: number,
  depth: AiVaultSessionDepth,
  sessions: AiVaultSession[],
  homes: readonly string[]
): void {
  // A page below its limit has no unseen tail. An older scan could restore a removed file.
  const coverage =
    depth !== 'unlimited' && sessions.length >= depth
      ? { depth, count: sessions.length, homes }
      : undefined
  if (order >= scope.confirmed) {
    scope.confirmed = order
    scope.coverage = coverage
    scope.rows = sessions.filter(isWslSession)
    rememberConfirmedWslSessions(scopeKey, scope.rows)
    return
  }

  // Scoped scans have separate budgets. Extend by identity, never by a position in the list.
  const current = scope.coverage
  if (
    !current ||
    current.homes.length === 0 ||
    current.count >= sessions.length ||
    aiVaultSessionDepthCovers(current.depth, depth) ||
    homes.some((home) => !current.homes.includes(home))
  ) {
    return
  }
  const extra = new Map(sessions.filter(isWslSession).map((row) => [row.id, row]))
  for (const row of scope.rows) {
    if (!extra.delete(row.id)) {
      return
    }
  }
  if (extra.size === 0) {
    return
  }
  scope.coverage = coverage
  const hadRows = scope.rows.length > 0
  scope.rows = [...scope.rows, ...extra.values()]
  if (lastConfirmedWslSessions.has(scopeKey)) {
    lastConfirmedWslSessions.set(scopeKey, scope.rows)
  } else if (!hadRows) {
    rememberConfirmedWslSessions(scopeKey, scope.rows)
  }
}

/** Scopes kept: the active one plus a few recently switched away from, for switching back. */
export const AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT = 4

function rememberConfirmedWslSessions(scopeKey: string, sessions: AiVaultSession[]): void {
  lastConfirmedWslSessions.delete(scopeKey)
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
