// Linked Dispatches' workers with their reports and stop reasons. Finished local workers are kept between
// reads and checked each read against one batched fingerprint of their rows, so the item views and the
// usage-limit pass re-read only running workers and workers whose rows changed.
import type { WorkerLineage } from '../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import { readWorkerDockReasons } from '../runtime/orchestration/dock/worker-dock-read'
import type { BotWorkRuntime } from './bot-work-runtime'
import type { BotWorkWorker } from './bot-work-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readWorkers } from './bot-work-workers-read'
import {
  batchTaskReports,
  DispatchWriteSequenceTracker,
  dockRevision,
  linkedWorkerRevision,
  printKey,
  readPrints
} from './bot-items-linked-worker-prints'
import {
  collectReadStatesAndFinished,
  finishedDispatchIds,
  partitionChangedHits,
  prepareKeepSlice,
  type Finished,
  type KeptWorkerEntry as Kept,
  type PendingFinished
} from './bot-items-linked-worker-admission'

export type LinkedWorkerState = {
  worker: BotWorkWorker | null
  report: { subject: string; body: string | null } | null
  /** Why it ended, as the chat's worker strip shows it. */
  reason?: string | null
}

/** A big profile's linked Dispatches (thousands) stay kept: a few MB for real workers, at most ~32 MB
 *  if every one were at the worker limit. Reports past their budget are read from the Task on use. */
const KEPT_MAX = 8_192
const KEPT_WORKER_MAX_CHARS = 2_048
const KEPT_REPORT_MAX_CHARS = 1_000_000
/** Workers kept per turn after a read, so keeping a cold profile's thousands never stalls a frame. */
const KEEP_SLICE = 256

export class LinkedWorkerStates {
  private readonly kept = new Map<string, Kept>()
  /** Kept refs by the Dispatches in their `notedBy`, so a notice naming one drops them at once. */
  private readonly refsOf = new Map<string, Set<string>>()
  private keptChars = 0
  private source: unknown = null
  /** The last logical external revision a read saw. */
  private version: string | null = null
  /** Counts every row notice: kept reads re-check fingerprints whenever this moves. */
  private writes = 0
  /** Counts deletions or unscoped notices; attributed writes to unrelated dispatches never abort caching. */
  private unscopedWrites = 0
  private readonly dispatchWrites = new DispatchWriteSequenceTracker()
  /** Finished workers reads found, kept a slice per turn once their callers replied. */
  private pending: {
    db: OrchestrationDb
    barrier: string
    items: Map<string, PendingFinished>
  } | null = null
  private draining = false

  constructor(private readonly workRuntime: BotWorkRuntime) {}

  /** Any write to a Dispatch's rows, or a paired server's verdict on one: kept reads ending at it go, since
   *  a fingerprint shows only the length and ends of long text such as a rewritten report. */
  noteWrite(dispatchIds: readonly string[] = [], deleted = false): void {
    this.writes += 1
    // A deleted Dispatch or unscoped notice may touch any lineage chain, so bump the global barrier.
    if (deleted || dispatchIds.length === 0) {
      this.unscopedWrites += 1
      if (deleted) {
        this.forgetAll()
        this.pending = null
      }
    }
    for (const dispatchId of dispatchIds) {
      for (const ref of this.refsOf.get(dispatchId) ?? []) {
        this.forget(ref)
      }
      this.dispatchWrites.record(dispatchId)
    }
  }

  /** Each ref's worker, report and stop reason: kept ones when their rows are unchanged, the rest read in
   *  one batch. Left out when unreadable; null when its records are gone. */
  async readStates(
    unique: readonly string[],
    includeReports = true
  ): Promise<{
    states: Map<string, LinkedWorkerState | null>
    keep: () => void
    stale: () => boolean
  }> {
    const db = this.workRuntime.getOrchestrationDb()
    if (db !== this.source) {
      this.forgetAll()
      this.source = db
    }
    const stamp = this.syncStamp(db)
    const barrier = this.barrierOf(db)
    const readStartSeq = this.dispatchWrites.current()
    const candidates = unique.flatMap((ref) => {
      const kept = this.kept.get(ref)
      return kept ? [[ref, kept] as const] : []
    })
    const prints = readPrints(
      db,
      candidates.flatMap(([, kept]) => (kept.checkedAt === stamp ? [] : [kept]))
    )
    const missing = unique.filter((ref) => !this.kept.has(ref))
    const hits: [string, Kept][] = []
    for (const [ref, kept] of candidates) {
      if (kept.checkedAt !== stamp) {
        const now = prints.get(printKey(kept))
        if (stamp === null || now?.print !== kept.print) {
          this.forget(ref)
          missing.push(ref)
          continue
        }
        kept.reason = now.reason
        kept.checkedAt = stamp
      }
      // Most recently used last, so the oldest falls out first.
      this.kept.delete(ref)
      this.kept.set(ref, kept)
      hits.push([ref, kept])
    }
    const lineageOf = new Map<string, WorkerLineage>()
    const workers =
      missing.length > 0 ? await readWorkers(this.workRuntime, missing, lineageOf) : new Map()
    let used = hits
    const [changedRefs, checked] = this.changedSince(db, stamp, hits)
    if (changedRefs.size > 0) {
      const partitioned = partitionChangedHits(hits, changedRefs, workers, lineageOf)
      used = partitioned.used
      for (const [ref, worker] of await readWorkers(
        this.workRuntime,
        partitioned.rereadRefs,
        lineageOf
      )) {
        workers.set(ref, worker)
      }
    }
    // Batch-fetch Task results once for all workers and uncached-report hits instead of per-worker getTask.
    const vals = includeReports ? [...workers.values()] : []
    const neededTaskIds = includeReports
      ? [
          ...used.flatMap(([, kept]) => (kept.report === undefined ? [kept.worker.taskId] : [])),
          ...vals.flatMap((w) => (w?.host === 'local' ? [w.taskId] : []))
        ]
      : []
    const taskResults = batchTaskReports(db, neededTaskIds)
    const reasons = readWorkerDockReasons(
      db,
      vals.flatMap((w) => w?.dispatchId ?? [])
    )
    const { states, finished } = collectReadStatesAndFinished({
      used,
      workers,
      taskResults,
      reasons,
      lineageOf,
      keptChars: this.keptChars,
      maxReportChars: KEPT_REPORT_MAX_CHARS,
      includeReports
    })
    return {
      states,
      // Keep untouched finished workers even when unrelated dispatches wrote before or after return.
      keep: () => {
        if (barrier !== null && this.barrierOf(db) === barrier && finished.length > 0) {
          const untouched = finished.filter(
            (item) => !this.dispatchWrites.hasWriteSince(finishedDispatchIds(item), readStartSeq)
          )
          if (untouched.length > 0) {
            this.queue(db, barrier, untouched, readStartSeq)
          }
        }
      },
      stale: () => this.changedSince(db, checked, used)[0].size > 0
    }
  }

  /** Kept refs changed by a write since `stamp`, and the stamp checked at; changed ones are dropped. */
  private changedSince(
    db: OrchestrationDb,
    stamp: string | null,
    hits: readonly (readonly [string, Kept])[]
  ): [Set<string>, string | null] {
    const now = this.syncStamp(db)
    if (now === stamp || hits.length === 0) {
      return [new Set(), now]
    }
    const prints = readPrints(
      db,
      hits.map(([, kept]) => kept)
    )
    const changed = new Set<string>()
    for (const [ref, kept] of hits) {
      const print = prints.get(printKey(kept))
      if (this.kept.get(ref) !== kept || now === null || print?.print !== kept.print) {
        if (this.kept.get(ref) === kept) {
          this.forget(ref)
        }
        changed.add(ref)
        continue
      }
      kept.reason = print.reason
      kept.checkedAt = now
    }
    return [changed, now]
  }

  private queue(
    db: OrchestrationDb,
    barrier: string,
    finished: readonly Finished[],
    readStartSeq: number
  ): void {
    if (this.pending?.db !== db || this.pending.barrier !== barrier) {
      this.pending = { db, barrier, items: new Map() }
    }
    for (const item of finished) {
      this.pending.items.set(item.ref, { item, readStartSeq })
    }
    if (!this.draining) {
      this.draining = true
      setImmediate(() => this.keepLater())
    }
  }

  /** Keeps a slice of the queue per turn while the global barrier holds; skips any item written meanwhile. */
  private keepLater(): void {
    const pending = this.pending
    const db = this.workRuntime.getOrchestrationDb()
    if (!pending || pending.db !== db || this.barrierOf(db) !== pending.barrier) {
      this.pending = null
      this.draining = false
      return
    }
    const slice = prepareKeepSlice(
      db,
      pending.items,
      (ids, sinceSeq) => this.dispatchWrites.hasWriteSince(ids, sinceSeq),
      new Set(this.kept.keys()),
      this.keptChars,
      {
        sliceSize: KEEP_SLICE,
        maxWorkerChars: KEPT_WORKER_MAX_CHARS,
        maxReportChars: KEPT_REPORT_MAX_CHARS
      }
    )
    const prints = readPrints(
      db,
      slice.map(([, kept]) => kept)
    )
    const nowStamp = this.stampOf(db)
    if (nowStamp !== null && this.barrierOf(db) === pending.barrier) {
      for (const [ref, kept, readStartSeq] of slice) {
        if (this.dispatchWrites.hasWriteSince(kept.notedBy, readStartSeq)) {
          continue
        }
        const entry = prints.get(printKey(kept))
        if (entry && !entry.hasFollowUp) {
          this.keep(ref, { ...kept, print: entry.print, reason: entry.reason, checkedAt: nowStamp })
        }
      }
    }
    if (pending.items.size > 0) {
      setImmediate(() => this.keepLater())
    } else {
      this.pending = null
      this.draining = false
    }
  }

  private syncStamp(db: OrchestrationDb): string | null {
    const version = linkedWorkerRevision(db)
    if (version !== this.version) {
      this.forgetAll()
      this.version = version
    }
    return this.stampOf(db, version)
  }

  private stampOf(db: OrchestrationDb, version = linkedWorkerRevision(db)): string | null {
    return version === null ? null : `${this.writes}:${version}:${dockRevision(db)}`
  }

  private barrierOf(db: OrchestrationDb, version = linkedWorkerRevision(db)): string | null {
    return version === null ? null : `${this.unscopedWrites}:${version}:${dockRevision(db)}`
  }

  private keep(ref: string, kept: Kept): void {
    this.forget(ref)
    for (const oldest of this.kept.keys()) {
      if (this.kept.size < KEPT_MAX) {
        break
      }
      this.forget(oldest)
    }
    const value =
      this.keptChars + kept.chars <= KEPT_REPORT_MAX_CHARS
        ? kept
        : { ...kept, report: undefined, chars: 0 }
    this.kept.set(ref, value)
    this.keptChars += value.chars
    for (const dispatchId of value.notedBy) {
      const refs = this.refsOf.get(dispatchId) ?? new Set()
      refs.add(ref)
      this.refsOf.set(dispatchId, refs)
    }
  }

  private forget(ref: string): void {
    const kept = this.kept.get(ref)
    if (kept) {
      this.kept.delete(ref)
      this.keptChars -= kept.chars
      for (const dispatchId of kept.notedBy) {
        const refs = this.refsOf.get(dispatchId)
        refs?.delete(ref)
        if (refs?.size === 0) {
          this.refsOf.delete(dispatchId)
        }
      }
    }
  }

  private forgetAll(): void {
    this.kept.clear()
    this.refsOf.clear()
    this.keptChars = 0
  }
}
