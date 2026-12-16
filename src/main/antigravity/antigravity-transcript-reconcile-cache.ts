// Bounded per-session file-stamp cache and deterministic-failure cooldown for Antigravity reconcile.

import { BoundedMap } from '../../shared/collections/bounded-map'
import type { AntigravityTranscriptSource } from './antigravity-transcript-source-discovery'

const FAILURE_COOLDOWN_MS = 30_000
const MAX_CACHED_STAMPS = 512

export type ReconcileCacheEntry = {
  source?: AntigravityTranscriptSource
  cacheKey: string
  identityKey: string
  outcome: 'ok' | 'cooldown' | 'advanced' | 'busy'
  boundary?: string
  expiresAt?: number
}

const reconciledStamps = new BoundedMap<string, ReconcileCacheEntry>({
  maxEntries: MAX_CACHED_STAMPS
})

export function reconcileCursorKey(cursor: { epoch: string; sequence: number }): string {
  return `${cursor.epoch}:${cursor.sequence}`
}

export function getReconcileCacheEntry(sessionId: string): ReconcileCacheEntry | undefined {
  return reconciledStamps.get(sessionId)
}

export function forgetReconcileCacheEntry(sessionId: string): void {
  reconciledStamps.delete(sessionId)
}

export function storeReconcileSuccess(
  sessionId: string,
  identityKey: string,
  source: AntigravityTranscriptSource
): void {
  reconciledStamps.set(sessionId, { source, cacheKey: source.cacheKey, identityKey, outcome: 'ok' })
}

export function storeReconcileCooldown(
  sessionId: string,
  identityKey: string,
  cacheKey: string,
  source?: AntigravityTranscriptSource
): void {
  reconciledStamps.set(sessionId, {
    source,
    cacheKey,
    identityKey,
    outcome: 'cooldown',
    expiresAt: Date.now() + FAILURE_COOLDOWN_MS
  })
}

export function storeReconcileBoundary(
  sessionId: string,
  identityKey: string,
  source: AntigravityTranscriptSource,
  boundary: string,
  outcome: 'advanced' | 'busy'
): void {
  reconciledStamps.set(sessionId, {
    source,
    cacheKey: source.cacheKey,
    identityKey,
    boundary,
    outcome
  })
}
