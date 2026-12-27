// Bounded per-session file-stamp cache and deterministic-failure cooldown for Antigravity reconcile.

import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { AntigravityTranscriptSource } from './antigravity-transcript-source-discovery'

const FAILURE_COOLDOWN_MS = 30_000
const MAX_CACHED_STAMPS = 512

export type ReconcileCacheEntry = {
  source?: AntigravityTranscriptSource
  cacheKey: string
  stamp: string
  providerSessionId: string
  cursor: string
  boundaryKey: string
  outcome: 'ok' | 'cooldown'
  expiresAt?: number
}

const reconciledStamps = new BoundedMap<string, ReconcileCacheEntry>({
  maxEntries: MAX_CACHED_STAMPS
})

export function reconcileCursorKey(cursor: { epoch: string; sequence: number }): string {
  return `${cursor.epoch}:${cursor.sequence}`
}

export async function readReconcileBoundaryKey(
  journal: StructuredAgentSessionGoneRun['journal']
): Promise<string> {
  const [floor, newestTurn] = await Promise.all([
    journal.reads.contextFloor(),
    journal.reads.newestTurn()
  ])
  return `${floor?.sequence ?? 0}:${newestTurn?.turnId ?? ''}:${newestTurn?.state ?? ''}:${newestTurn?.outcome ?? ''}`
}

export function getReconcileCacheEntry(sessionId: string): ReconcileCacheEntry | undefined {
  return reconciledStamps.get(sessionId)
}

export function forgetReconcileCacheEntry(sessionId: string): void {
  reconciledStamps.delete(sessionId)
}

export async function matchesCleanReconcileCache(
  sessionId: string,
  cached: ReconcileCacheEntry,
  journal: StructuredAgentSessionGoneRun['journal'],
  currentCursor: string,
  now: number,
  source?: AntigravityTranscriptSource,
  signal?: AbortSignal
): Promise<boolean> {
  if (cached.outcome === 'cooldown') {
    return (cached.expiresAt ?? 0) > now
  }
  if (cached.cursor === currentCursor) {
    return true
  }
  const boundary = await readReconcileBoundaryKey(journal)
  if (boundary === cached.boundaryKey) {
    if (signal?.aborted) {
      return true
    }
    reconciledStamps.set(sessionId, {
      ...cached,
      ...(source ? { source } : {}),
      cursor: currentCursor
    })
    return true
  }
  return false
}

export function storeReconcileSuccess(
  sessionId: string,
  providerSessionId: string,
  source: AntigravityTranscriptSource,
  cursor: string,
  boundaryKey: string
): void {
  reconciledStamps.set(sessionId, {
    source,
    cacheKey: source.cacheKey,
    stamp: source.stamp,
    providerSessionId,
    cursor,
    boundaryKey,
    outcome: 'ok'
  })
}

export function storeReconcileCooldown(
  sessionId: string,
  providerSessionId: string,
  cacheKey: string,
  cursor: string,
  source?: AntigravityTranscriptSource
): void {
  reconciledStamps.set(sessionId, {
    ...(source ? { source } : {}),
    cacheKey,
    stamp: source?.stamp ?? '',
    providerSessionId,
    cursor,
    boundaryKey: '',
    outcome: 'cooldown',
    expiresAt: Date.now() + FAILURE_COOLDOWN_MS
  })
}
