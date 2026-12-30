import { randomUUID } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import type { WorkerDockPresence } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { WorkerDockSnapshot } from '../../../../shared/orchestration/dock/worker-dock'
import type { DispatchContextRow, RunRow } from './orchestration-records'

const sources = new WeakMap<Database.Database, WorkerDockSourcePresence>()
export function workerDockSourcesFor(db: Database.Database) {
  return sources.get(db)
}

/** Presence and invalidation use existing write receipts; this class never reads SQLite. */
export class WorkerDockSourcePresence {
  private readonly epoch = randomUUID()
  private sequence = 0
  private readonly changed = new Set<string>()
  private readonly versions = new Map<string, number>()
  private readonly values = new Map<string, WorkerDockPresence>()
  private readonly seeded = new Set<string>()
  /** Sources a current read has seeded; a seed request for one answers without reading. */
  private readonly currentSeeded = new Set<string>()
  /** Whether the last current read showed Other chats rows or kept watching for them. Only current
   *  reads set it, so an older client's full read never closes an island it does not draw. */
  private readonly elsewhereOpen = new Map<string, boolean>()
  private readonly sourcesWithoutProviderFailures = new Set<string>()
  private listener: (() => void) | undefined
  private readonly remoteListeners = new Map<string, Set<() => void>>()
  private readonly dispatchSources = new Map<string, string>()
  private readonly fallbackByRun = new Map<string, Set<string>>()
  private readonly runs = new Map<string, string | null>()

  constructor(db: Database.Database) {
    sources.set(db, this)
  }

  watch(listener: () => void): () => void {
    this.listener = listener
    return () => {
      if (this.listener === listener) {
        this.listener = undefined
      }
    }
  }

  watchRemote(source: string, listener: () => void): () => void {
    const listeners = this.remoteListeners.get(source) ?? new Set<() => void>()
    listeners.add(listener)
    this.remoteListeners.set(source, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this.remoteListeners.delete(source)
      }
    }
  }

  invalidateRemote(source: string): void {
    this.invalidate(source)
    this.remoteListeners.get(source)?.forEach((listener) => listener())
  }

  needsSeed(source: string): boolean {
    return !this.currentSeeded.has(source)
  }

  /** Whether any read has mapped this source's workers yet. */
  needsDispatchSeed(source: string): boolean {
    return !this.seeded.has(source)
  }

  rememberDispatch(row: DispatchContextRow | undefined): void {
    if (!row) {
      return
    }
    if (!row.creator_orca_session_id && !row.creator_dispatch_id) {
      let fallback = this.fallbackByRun.get(row.run_id)
      if (!fallback) {
        fallback = new Set()
        this.fallbackByRun.set(row.run_id, fallback)
      }
      fallback.add(row.id)
    } else {
      this.fallbackByRun.get(row.run_id)?.delete(row.id)
    }
    const source =
      row.creator_orca_session_id ??
      (row.creator_dispatch_id === null ? this.runs.get(row.run_id) : null)
    if (source) {
      this.dispatchSources.set(row.id, source)
    }
  }

  rememberRun(row: RunRow | undefined): void {
    if (!row) {
      return
    }
    const previous = this.runs.get(row.id)
    const source = row.coordinator_orca_session_id
    this.runs.set(row.id, source)
    if (previous === source) {
      return
    }
    for (const id of this.fallbackByRun.get(row.id) ?? []) {
      const before = this.dispatchSources.get(id)
      if (source) {
        this.dispatchSources.set(id, source)
      } else {
        this.dispatchSources.delete(id)
      }
      if (before) {
        this.invalidate(before)
      }
      if (source) {
        this.invalidate(source)
      }
    }
  }

  changedDispatch(id: string): void {
    const source = this.dispatchSources.get(id)
    if (source) {
      this.invalidate(source)
    }
  }

  changedDispatchProgress(id: string): void {
    const source = this.dispatchSources.get(id)
    if (source) {
      this.invalidate(source, false)
    }
  }

  /** Drops deleted Dispatches, which nothing can change or read again. */
  forgetDispatches(runId: string, dispatchIds: Iterable<string>): void {
    const fallback = this.fallbackByRun.get(runId)
    for (const id of dispatchIds) {
      this.dispatchSources.delete(id)
      fallback?.delete(id)
    }
    if (fallback?.size === 0) {
      this.fallbackByRun.delete(runId)
    }
  }

  /** Drops a deleted Run and any remaining Dispatches, which nothing can change or read again. */
  forgetRun(runId: string, dispatchIds: Iterable<string> = []): void {
    this.runs.delete(runId)
    this.fallbackByRun.delete(runId)
    for (const id of dispatchIds) {
      this.dispatchSources.delete(id)
    }
  }

  forgetWorkers(): void {
    this.changedHistory()
    this.dispatchSources.clear()
    this.fallbackByRun.clear()
    this.elsewhereOpen.clear()
  }

  changedHistory(): void {
    for (const source of this.values.keys()) {
      this.invalidate(source)
    }
  }

  invalidate(source: string, membership = true): void {
    this.versions.set(source, ++this.sequence)
    if (membership) {
      const previous = this.values.get(source)
      this.values.set(
        source,
        previous?.open ? previous : { revision: `${this.epoch}:${this.sequence}`, open: true }
      )
      this.changed.add(source)
      this.listener?.()
    }
  }

  rememberSnapshot(
    source: string,
    snapshot: WorkerDockSnapshot,
    omitted: readonly string[] = [],
    current?: { elsewhereOpen: boolean; seeded: boolean }
  ): void {
    const first = !this.seeded.has(source)
    if (first) {
      this.seeded.add(source)
    }
    if (current) {
      this.elsewhereOpen.set(source, current.elsewhereOpen)
      // Not while the backfill of earlier handoffs is pending, so a later seed reads again.
      if (current.seeded) {
        this.currentSeeded.add(source)
      }
    }
    const open =
      snapshot.identities.length > 0 ||
      snapshot.hasUnverifiedWorkers === true ||
      this.elsewhereOpen.get(source) === true
    const previous = this.values.get(source)
    if (open || previous) {
      const next =
        previous?.open === open
          ? previous
          : { revision: `${this.epoch}:${this.version(source)}`, open }
      if (next !== previous) {
        this.values.set(source, next)
        this.changed.add(source)
        this.listener?.()
      }
    }
    if (first) {
      for (const row of snapshot.identities) {
        this.dispatchSources.set(row.dispatchId, source)
      }
      for (const id of omitted) {
        this.dispatchSources.set(id, source)
      }
    }
  }

  /** Maps other chats' counted workers to their own sources, so a settle path that never re-reads
   *  the Dispatch row still invalidates that source (and the stream watching it re-reads). */
  rememberElsewhereDispatches(rows: Iterable<{ source: string; dispatchId: string }>): void {
    for (const row of rows) {
      this.dispatchSources.set(row.dispatchId, row.source)
    }
  }

  version(source: string): number {
    return this.versions.get(source) ?? 0
  }

  hasProviderFailures(source: string): boolean {
    return !this.sourcesWithoutProviderFailures.has(source)
  }

  providerFailed(source: string): void {
    this.sourcesWithoutProviderFailures.delete(source)
    this.invalidate(source)
  }

  acknowledgmentChanged(source: string, restoring: boolean): void {
    if (restoring) {
      this.sourcesWithoutProviderFailures.delete(source)
    }
    this.invalidate(source)
  }

  rememberNoProviderFailures(source: string): void {
    this.sourcesWithoutProviderFailures.add(source)
  }

  get hasChanges(): boolean {
    return this.changed.size > 0
  }

  changedSources(): readonly string[] {
    const changed = [...this.changed]
    this.changed.clear()
    return changed
  }

  read(source: string): WorkerDockPresence | undefined {
    return this.values.get(source)
  }
}
