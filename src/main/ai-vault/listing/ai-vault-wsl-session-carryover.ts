import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'

// The WSL rows of the last scan whose WSL roots a confirmed running list named, per scope key.
// Past the cap, the scope whose latest scan is oldest is evicted, so retired scopes don't pile up.
const lastConfirmedWslSessions = new Map<string, { sessions: AiVaultSession[]; scan: number }>()

// Scans are numbered as they start, since they can finish in another order.
let latestScan = 0
// A confirmed scan no newer than this is ignored, whatever its scope.
let ignoredThroughScan = 0
// Kept for scopes with no remembered rows too: a late scan must not bring theirs back.
const CONFIRMED_SCAN_LIMIT = 64
const latestConfirmedScan = new Map<string, number>()

export function startAiVaultWslSessionScan(): number {
  return ++latestScan
}

/** Scopes kept: the active one plus a few recently switched away from, for switching back. */
export const AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT = 4

function rememberConfirmedWslSessions(
  scopeKey: string,
  sessions: AiVaultSession[],
  scan: number
): void {
  if (scan <= (latestConfirmedScan.get(scopeKey) ?? ignoredThroughScan)) {
    return
  }
  latestConfirmedScan.set(scopeKey, scan)
  if (latestConfirmedScan.size > CONFIRMED_SCAN_LIMIT) {
    const [[oldestKey, oldestScan]] = [...latestConfirmedScan].sort(([, a], [, b]) => a - b)
    latestConfirmedScan.delete(oldestKey)
    ignoredThroughScan = Math.max(ignoredThroughScan, oldestScan)
  }
  // A confirmed scan with no WSL rows has nothing to carry; don't spend a slot on it.
  if (sessions.length === 0) {
    lastConfirmedWslSessions.delete(scopeKey)
    return
  }
  // An unconfirmed scan newer than this one may have used the scope since.
  const usedAt = Math.max(lastConfirmedWslSessions.get(scopeKey)?.scan ?? 0, scan)
  lastConfirmedWslSessions.set(scopeKey, { sessions, scan: usedAt })
  if (lastConfirmedWslSessions.size > AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT) {
    const [oldest] = [...lastConfirmedWslSessions].sort(([, a], [, b]) => a.scan - b.scan)
    lastConfirmedWslSessions.delete(oldest[0])
  }
}

const isWslSession = (session: AiVaultSession): boolean => isWslUncPath(session.filePath)

// Mark only the fallback copy. Other cached scans may still hold the confirmed row.
const carriedFromWsl = Symbol('carriedFromWsl')

export function isCarriedWslSession(session: AiVaultSession): boolean {
  return carriedFromWsl in session
}

/**
 * A failed running-list probe says nothing about WSL: keep the last confirmed WSL rows, marked
 * partial, rather than letting every WSL session vanish until the probe recovers.
 */
export function carryOverUnconfirmedWslSessions(
  scopeKey: string,
  result: AiVaultListResult,
  wslConfirmed: boolean,
  scan: number
): AiVaultListResult {
  if (wslConfirmed) {
    rememberConfirmedWslSessions(scopeKey, result.sessions.filter(isWslSession), scan)
    return result
  }
  const confirmed = lastConfirmedWslSessions.get(scopeKey)
  if (confirmed) {
    // Carrying a scope over is using it: keep the active scope ahead of retired ones.
    confirmed.scan = Math.max(confirmed.scan, scan)
  }
  const present = new Set(result.sessions.map((session) => session.id))
  const carried = (confirmed?.sessions ?? []).filter((session) => !present.has(session.id))
  if (carried.length === 0) {
    return result
  }
  const displayOnly = carried.map((session) => ({ ...session, [carriedFromWsl]: true }))
  return {
    ...result,
    sessions: [...result.sessions, ...displayOnly].sort((a, b) =>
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
  lastConfirmedWslSessions.clear()
  latestConfirmedScan.clear()
  ignoredThroughScan = latestScan
}
