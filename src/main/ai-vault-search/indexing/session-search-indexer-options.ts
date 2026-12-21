import type { SessionCommittedStat } from '../../ai-vault/discovery/session-discovery-stat-cache'
import type { SessionSearchDegradedRoot } from '../discovery/session-search-degraded-roots'
import type { SessionSearchClock } from './session-search-clock'
import type { SessionSearchScanRoots } from '../discovery/session-search-scan-roots'
import type { SessionSearchIndexStore } from '../storage/session-search-store-types'

export type SessionSearchIndexPhase = 'idle' | 'indexing' | 'current' | 'degraded' | 'closed'

export type SessionSearchIndexStatus = {
  phase: SessionSearchIndexPhase
  /** Rows indexed through the file stat they record. */
  filesIndexed: number
  /** Due rows plus unread candidates deferred by the last pass, which may have no row yet. */
  filesDue: number
  /** Rows whose last read did not commit. */
  filesFailed: number
  messagesIndexed: number
  degradedRoots: SessionSearchDegradedRoot[]
  lastReconcileAt: number | null
  /** Last full sweep with no deferred reads; null until one completes. */
  lastSweepCompletedAt: number | null
  sessionsByAgent: Record<string, number>
}

export const DEFAULT_SESSION_SEARCH_RECONCILE_INTERVAL_MS = 20_000
export const DEFAULT_SESSION_SEARCH_RECENT_PER_AGENT = 12
/** Allow a quarter-interval read budget, checked between files; rearm after the pass settles. */
export const DEFAULT_SESSION_SEARCH_PASS_DEADLINE_FRACTION = 4
/** Periodic full sweeps discover old or restored sources that recent cycles cannot see. */
export const DEFAULT_SESSION_SEARCH_FULL_SWEEP_EVERY_CYCLES = 15

export type SessionSearchManagedStore = SessionSearchIndexStore & {
  readonly generation: number
  committedStat(path: string): SessionCommittedStat | undefined
  prepare(phase?: 'initialize'): Promise<void>
  flush(): Promise<void>
  retired(): Promise<void>
  shrinkMemory?(): void
}

export type SessionSearchStoreFactory = (args: {
  databasePath: string
  onError: (error: unknown) => void
  onInvalidated: () => void
}) => SessionSearchManagedStore

export type SessionSearchIndexerOptions = {
  databasePath: string
  roots: SessionSearchScanRoots
  /** Full sweeps refresh host roots; recent cycles reuse the last snapshot. */
  resolveRoots?: (signal: AbortSignal) => Promise<SessionSearchScanRoots>
  /** null = all history; otherwise only transcripts modified within this many days. */
  historyDays: number | null
  clock?: SessionSearchClock
  reconcileIntervalMs?: number
  recentPerAgent?: number
  /** Read budget checked between files; unfinished candidates remain owed on the next pass. */
  passDeadlineMs?: number
  fullSweepEveryCycles?: number
  /** Override the default worker-backed store (used by the dedicated scanner child process). */
  createStore?: SessionSearchStoreFactory
  /** On a warm DB, run a fast recent-files pass before the full sweep so cold wakes catch up in milliseconds. */
  recentBeforeInitialSweep?: boolean
  /** Notified whenever a reconcile pass begins so the host process holds off idle retirement. */
  onPassStarted?: () => void
  /** Notified whenever a reconcile pass completes so the host process can release idle memory or retire. */
  onPassSettled?: () => void
  onError?: (error: unknown) => void
}
