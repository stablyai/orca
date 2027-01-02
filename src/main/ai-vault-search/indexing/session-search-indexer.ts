import { systemSessionSearchClock, type SessionSearchClock } from './session-search-clock'
import {
  DEFAULT_SESSION_SEARCH_FULL_SWEEP_EVERY_CYCLES,
  DEFAULT_SESSION_SEARCH_PASS_DEADLINE_FRACTION,
  DEFAULT_SESSION_SEARCH_RECENT_PER_AGENT,
  DEFAULT_SESSION_SEARCH_RECONCILE_INTERVAL_MS,
  type SessionSearchIndexPhase,
  type SessionSearchIndexStatus,
  type SessionSearchIndexerOptions,
  type SessionSearchManagedStore
} from './session-search-indexer-options'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { runSessionSearchPass } from './session-search-pass'
import { sessionSearchHistoryCutoffMs } from '../session-search-retention-policy'
import type { SessionSearchStateCounts } from '../storage/session-search-store-types'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import type { SessionSearchDegradedRoot } from '../discovery/session-search-degraded-roots'
import { SessionSearchWorkLoop } from './session-search-work-loop'
import { AntigravityWorkspaceSearchCache } from './session-search-antigravity-workspace-cache'
import { SessionDiscoveryStatCache } from '../../ai-vault/discovery/session-discovery-stat-cache'

// Files untouched this long reuse their indexed stat until a scheduled sweep or a directory change.
const SESSION_SEARCH_QUIET_FILE_MS = 24 * 60 * 60_000

// Duplicate indexers would register competing consumers and fence each other’s writes.
const liveIndexerPaths = new Set<string>()

type SessionSearchPassRun = {
  settled: Promise<void>
  /** Undefined until settled; null means complete, Error means failed or incomplete. */
  error: Error | null | undefined
}

/** Reconfigure by closing and constructing anew; persisted file rows determine which reads are owed. */
export class SessionSearchIndexer {
  private roots: SessionSearchIndexerOptions['roots']
  private readonly ownershipPath: string
  private readonly clock: SessionSearchClock
  private readonly intervalMs: number
  private readonly passDeadlineMs: number
  private readonly recentPerAgent: number
  private readonly fullSweepEveryCycles: number
  private readonly onError: (error: unknown) => void

  private readonly loop: SessionSearchWorkLoop
  private readonly store: SessionSearchManagedStore
  private readonly unregister: () => void
  /** Null means unobserved; an empty set records a real pass. */
  private previousRootsWithFiles: ReadonlySet<string> | null = null
  private degradedRoots: SessionSearchDegradedRoot[] = []
  private lastReconcileAt: number | null = null
  private lastSweepCompletedAt: number | null = null
  /** Deferred candidates outside the database’s due-row count. */
  private left = 0
  private lastCounts: SessionSearchStateCounts | null = null
  private cyclesSinceSweep = 0
  private sweepNext = false
  /** Deferred reads repeat full discovery with reused stats until a pass finishes its reads. */
  private drainNext = false
  private readonly statCache = new SessionDiscoveryStatCache((path) =>
    this.store.committedStat(path)
  )
  private readonly antigravityWorkspaceCache = new AntigravityWorkspaceSearchCache()
  private started = false
  private closed = false
  private passing = false
  private runningFull = false
  private activePass: SessionSearchPassRun | null = null
  private initialRecentPass = false
  private initialCatchupResolve: (() => void) | null = null
  private readonly initialCatchupPromise: Promise<void>

  constructor(private readonly options: SessionSearchIndexerOptions) {
    this.roots = options.roots
    this.ownershipPath = resolve(options.databasePath)
    this.clock = options.clock ?? systemSessionSearchClock
    this.intervalMs = options.reconcileIntervalMs ?? DEFAULT_SESSION_SEARCH_RECONCILE_INTERVAL_MS
    this.passDeadlineMs =
      options.passDeadlineMs ??
      Math.max(1, Math.floor(this.intervalMs / DEFAULT_SESSION_SEARCH_PASS_DEADLINE_FRACTION))
    this.recentPerAgent = options.recentPerAgent ?? DEFAULT_SESSION_SEARCH_RECENT_PER_AGENT
    this.fullSweepEveryCycles = Math.max(
      1,
      options.fullSweepEveryCycles ?? DEFAULT_SESSION_SEARCH_FULL_SWEEP_EVERY_CYCLES
    )
    const onError = options.onError ?? ((error) => console.warn('[ai-vault-search]', error))
    this.onError = onError
    this.loop = new SessionSearchWorkLoop({
      clock: this.clock,
      intervalMs: this.intervalMs,
      onFailure: onError
    })
    this.initialCatchupPromise = new Promise<void>((resolveCatchup) => {
      this.initialCatchupResolve = resolveCatchup
    })
    if (liveIndexerPaths.has(this.ownershipPath)) {
      throw new Error(
        `SessionSearchIndexer: ${options.databasePath} already has a live indexer; close it first`
      )
    }
    // Claim ownership before async initialization so another indexer cannot race the writer open.
    const onInvalidated = (): void => {
      this.sweepNext = true
      this.antigravityWorkspaceCache.clear()
    }
    this.store =
      options.createStore?.({
        databasePath: options.databasePath,
        onError,
        onInvalidated
      }) ?? new SessionSearchWorkerStore(options.databasePath, onError, onInvalidated)
    liveIndexerPaths.add(this.ownershipPath)
    this.store.setRetentionCutoffMs(this.cutoffMs())
    this.unregister = registerSessionSearchIndexConsumer(this.store)
  }

  /** Begin with a full sweep (or a fast recent pass first on a warm DB when configured). */
  start(): Promise<void> {
    if (this.closed || this.started) {
      return this.loop.settled
    }
    this.started = true
    this.initialRecentPass =
      this.options.recentBeforeInitialSweep === true && (this.readCounts()?.current ?? 0) > 0
    this.sweepNext = !this.initialRecentPass
    return this.tick()
  }

  /** Resolves once the initial recent-files catch-up (or first full sweep on an empty DB) finishes. */
  coldCatchupSettled(): Promise<void> {
    return this.initialCatchupPromise.then(() => this.store.flush())
  }

  get isPassing(): boolean {
    return this.passing
  }

  /** Queue a pass now; requires a started, open indexer. */
  reconcile(options: { full?: boolean; joinInFlightFull?: boolean } = {}): Promise<void> {
    if (this.closed) {
      throw new Error('SessionSearchIndexer.reconcile: the indexer is closed')
    }
    if (!this.started) {
      throw new Error('SessionSearchIndexer.reconcile: start() first')
    }
    if (options.joinInFlightFull && options.full === true && this.runningFull && this.activePass) {
      return this.awaitReconcile(this.activePass)
    }
    this.sweepNext ||= options.full === true
    return this.awaitReconcile(this.queuePass())
  }

  generation(): number {
    return this.store.generation
  }

  status(): SessionSearchIndexStatus {
    // Use cached counts after close to avoid reading a shut database.
    const settled = (this.closed ? this.lastCounts : this.readCounts()) ?? {
      current: 0,
      due: 0,
      failed: 0,
      sessionsByAgent: {},
      messages: 0
    }
    return {
      phase: this.phase(settled),
      filesIndexed: settled.current,
      filesDue: settled.due + this.left,
      filesFailed: settled.failed,
      messagesIndexed: settled.messages,
      degradedRoots: this.degradedRoots.map((root) => ({ ...root })),
      lastReconcileAt: this.lastReconcileAt,
      lastSweepCompletedAt: this.lastSweepCompletedAt,
      sessionsByAgent: { ...settled.sessionsByAgent }
    }
  }

  close(): Promise<void> {
    if (this.closed) {
      return this.store.retired()
    }
    // Preserve final counts for status calls after the store closes.
    this.lastCounts = this.readCounts() ?? this.lastCounts
    this.closed = true
    this.resolveInitialCatchup()
    // Cancel queued and in-flight passes before closing their store.
    this.loop.close()
    this.unregister()
    this.antigravityWorkspaceCache.clear()
    this.store.close()
    liveIndexerPaths.delete(this.ownershipPath)
    return this.store.retired()
  }

  async initialize(): Promise<void> {
    try {
      await this.store.prepare()
    } catch (error) {
      await this.close()
      throw error
    }
  }

  retired(): Promise<void> {
    return this.store.retired()
  }

  settled(): Promise<void> {
    return this.loop.settled.then(() => this.store.flush())
  }

  private readCounts(): SessionSearchStateCounts | null {
    try {
      const counts = this.store.stateCounts()
      this.lastCounts = counts
      return counts
    } catch (error) {
      this.onError(error)
      return this.lastCounts
    }
  }

  private phase(counts: SessionSearchStateCounts): SessionSearchIndexPhase {
    if (this.closed) {
      return 'closed'
    }
    if (!this.started) {
      return 'idle'
    }
    if (this.degradedRoots.length > 0 || counts.failed > 0) {
      return 'degraded'
    }
    return this.left === 0 && counts.due === 0 && this.lastSweepCompletedAt !== null
      ? 'current'
      : 'indexing'
  }

  private tick(): Promise<void> {
    return this.queuePass().settled
  }

  private queuePass(): SessionSearchPassRun {
    const run: SessionSearchPassRun = { settled: this.loop.settled, error: undefined }
    run.settled = this.loop.queue(
      async (signal) => {
        try {
          await this.pass(signal, run)
        } catch (error) {
          run.error = error instanceof Error ? error : new Error(String(error))
          throw error
        } finally {
          if (this.activePass === run) {
            this.activePass = null
          }
        }
      },
      () => void this.tick()
    )
    return run
  }

  private async awaitReconcile(run: SessionSearchPassRun): Promise<void> {
    await run.settled
    if (run.error === null) {
      return
    }
    throw run.error ?? new Error('SessionSearchIndexer.reconcile: indexing pass did not complete')
  }

  private async pass(signal: AbortSignal, run: SessionSearchPassRun): Promise<void> {
    // Refresh the cutoff each pass so purged transcripts cannot immediately be re-indexed.
    this.store.setRetentionCutoffMs(this.cutoffMs())
    const scheduled = this.sweepNext
    const full = scheduled || this.drainNext
    this.activePass = run
    // Consume the flags before awaiting so requests arriving during this pass survive.
    this.sweepNext = false
    this.drainNext = false
    this.passing = true
    this.runningFull = full
    this.options.onPassStarted?.()
    let settled = false
    let queueFullSweep = false
    try {
      if (scheduled && this.options.resolveRoots) {
        const roots = await this.options.resolveRoots(signal)
        if (signal.aborted) {
          return
        }
        this.roots = roots
      }
      this.statCache.beginPass(this.clock.now() - SESSION_SEARCH_QUIET_FILE_MS, !scheduled)
      const result = await runSessionSearchPass({
        store: this.store,
        roots: this.roots,
        full,
        skipPurge: !scheduled,
        recentPerAgent: this.recentPerAgent,
        previousRootsWithFiles: this.previousRootsWithFiles ?? undefined,
        readDeadline: () => {
          const startedAt = this.clock.now()
          return () => this.clock.now() - startedAt >= this.passDeadlineMs
        },
        statCache: this.statCache,
        listings: new SessionSearchDirectoryListings(),
        antigravityWorkspaceCache: this.antigravityWorkspaceCache,
        signal
      })
      if (!result.completed) {
        // Preserve previous health findings and retry the sweep after an incomplete pass.
        this.retry(scheduled, full)
        return
      }
      this.statCache.endPass()
      this.degradedRoots = result.degradedRoots
      this.previousRootsWithFiles = result.rootsWithFiles
      this.lastReconcileAt = this.clock.now()
      this.left = result.left
      // Repeat full discovery while backlogged so reads outside the recency window can progress.
      this.drainNext ||= result.outOfTime
      // Deferred reads prevent a sweep from establishing that the index is current.
      if (full && !result.outOfTime) {
        this.lastSweepCompletedAt = this.lastReconcileAt
      }
      if (scheduled) {
        this.cyclesSinceSweep = 0
      } else {
        // Drain passes count too, so a long backlog cannot postpone the full restat and purge.
        this.cyclesSinceSweep += 1
        if (this.cyclesSinceSweep >= this.fullSweepEveryCycles) {
          this.sweepNext = true
        }
      }
      this.store.shrinkMemory?.()
      if (result.outOfTime) {
        run.error = new Error(
          'SessionSearchIndexer.reconcile: passDeadlineMs expired with unread work'
        )
      } else if (!signal.aborted && !this.closed && this.store.acceptingReads !== false) {
        run.error = null
      }
      settled = true
      if (this.initialRecentPass) {
        this.initialRecentPass = false
        this.sweepNext = true
        queueFullSweep = true
      }
      this.resolveInitialCatchup()
    } catch (error) {
      // Retry a failed sweep rather than waiting for the periodic cadence.
      this.retry(scheduled, full)
      throw error
    } finally {
      this.passing = false
      this.runningFull = false
    }
    if (settled) {
      this.options.onPassSettled?.()
    }
    if (queueFullSweep && !this.closed) {
      void this.tick()
    }
  }

  private resolveInitialCatchup(): void {
    this.initialCatchupResolve?.()
    this.initialCatchupResolve = null
  }

  private retry(scheduled: boolean, full: boolean): void {
    this.sweepNext ||= scheduled
    this.drainNext ||= full && !scheduled
  }

  private cutoffMs(): number | null {
    return sessionSearchHistoryCutoffMs(this.options.historyDays, this.clock.now())
  }
}
import { resolve } from 'node:path'
