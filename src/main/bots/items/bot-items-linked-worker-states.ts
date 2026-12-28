// Linked Dispatches' workers with their reports and stop reasons. Finished local workers are kept between
// reads and checked each read against one batched fingerprint of their rows, so the item views and the
// usage-limit pass re-read only running workers and workers whose rows changed.
import type { WorkerLineage } from '../../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { linkedWorkerWrites } from '../../runtime/orchestration/db/worker-status-notice'
import type { WorkerRead } from './bot-items-link-join-deadline'
import { LinkedWorkerPhases } from './bot-item-worker-links'
import { readWorkers } from '../work/bot-work-workers-read'
import {
  DispatchWriteSequenceTracker,
  dockRevision,
  linkedWorkerRevision
} from './bot-items-linked-worker-prints'
import { printKey } from './bot-items-linked-worker-print-reads'
import {
  collectReadStatesAndFinished,
  finishedDispatchIds,
  partitionChangedHits,
  reportLength,
  type KeptWorkerEntry as Kept
} from './bot-items-linked-worker-admission'
import {
  LinkedWorkerKeepQueue,
  readLinkedWorkerPrintsOffThread,
  readLinkedWorkerReportsAndReasonsOffThread
} from './bot-items-linked-worker-keep-queue'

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

function emptySnapshot() {
  return {
    states: new Map<string, LinkedWorkerState | null>(),
    keep: () => {},
    publish: () => false,
    stale: async () => false
  }
}

export class LinkedWorkerStates {
  readonly phases = new LinkedWorkerPhases()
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
  private readonly noticeWrites = new DispatchWriteSequenceTracker()
  private dispatchWrites = new DispatchWriteSequenceTracker()
  /** Finished workers reads found, kept a slice per turn once their callers replied. */
  private readonly keepQueue: LinkedWorkerKeepQueue

  constructor(private readonly workRuntime: BotWorkRuntime) {
    this.keepQueue = new LinkedWorkerKeepQueue({
      getDb: () => this.workRuntime.getOrchestrationDb(),
      barrierOf: (db) => this.barrierOf(db),
      stampOf: (db) => this.stampOf(db),
      hasWriteSince: (ids, sinceSeq) => this.dispatchWrites.hasWriteSince(ids, sinceSeq),
      alreadyKept: ({ item, readStartSeq }) => {
        const kept = this.kept.get(item.ref)
        if (
          kept?.bodyOmitted &&
          !item.bodyOmitted &&
          item.report &&
          kept.dispatchId === item.latestId &&
          kept.resourceId === (item.resource?.id ?? null) &&
          kept.report?.subject === item.report.subject &&
          !this.dispatchWrites.hasWriteSince(kept.notedBy, readStartSeq)
        ) {
          const chars = reportLength(item.report)
          if (this.keptChars + chars - kept.chars <= KEPT_REPORT_MAX_CHARS) {
            this.keptChars += chars - kept.chars
            kept.chars = chars
            kept.report = structuredClone(item.report)
            kept.bodyOmitted = false
          }
        }
        return !!kept
      },
      getKeptChars: () => this.keptChars,
      onKeep: (ref, kept) => this.keep(ref, kept),
      limits: {
        sliceSize: KEEP_SLICE,
        maxWorkerChars: KEPT_WORKER_MAX_CHARS,
        maxReportChars: KEPT_REPORT_MAX_CHARS
      }
    })
  }

  /** Any write to a Dispatch's rows, or a paired server's verdict on one: kept reads ending at it go, since
   *  a fingerprint shows only the length and ends of long text such as a rewritten report. */
  noteWrite(dispatchIds: readonly string[] = [], deleted = false): void {
    this.writes += 1
    // A deleted Dispatch or unscoped notice may touch any lineage chain, so bump the global barrier.
    if (deleted || dispatchIds.length === 0) {
      this.unscopedWrites += 1
      if (deleted) {
        this.forgetAll()
        this.keepQueue.reset()
      }
    }
    for (const dispatchId of dispatchIds) {
      for (const ref of this.refsOf.get(dispatchId) ?? []) {
        this.forget(ref)
      }
      this.noticeWrites.record(dispatchId)
      this.dispatchWrites.record(dispatchId)
    }
  }

  /** Each ref's worker, report and stop reason: kept ones when their rows are unchanged, the rest read in
   *  one batch. Left out when unreadable; null when its records are gone. */
  async readStates(
    unique: readonly string[],
    includeReports = true,
    includeReportBody = true,
    signal?: AbortSignal
  ): Promise<{
    states: Map<string, LinkedWorkerState | null>
    keep: () => void | Promise<void>
    stale: (signal?: AbortSignal) => Promise<boolean>
    publish: (reads: Map<string, WorkerRead>) => boolean
  }> {
    const db = this.workRuntime.getOrchestrationDb()
    if (db !== this.source) {
      this.forgetAll()
      this.source = db
      this.dispatchWrites = linkedWorkerWrites.get(db.db) ?? new DispatchWriteSequenceTracker()
      linkedWorkerWrites.set(db.db, this.dispatchWrites)
    }
    const stamp = this.syncStamp(db)
    const barrier = this.barrierOf(db)
    const noticeStartSeq = this.noticeWrites.current()
    const readStartSeq = this.dispatchWrites.current()
    const unscoped = this.unscopedWrites
    const publish = this.phases.begin()
    const candidates = unique.flatMap((ref) => {
      const kept = this.kept.get(ref)
      return kept ? [[ref, kept] as const] : []
    })
    const candidateRefs = new Set(candidates.map(([ref]) => ref))
    const prints = await readLinkedWorkerPrintsOffThread(
      db,
      candidates.flatMap(([, kept]) => (kept.checkedAt === stamp ? [] : [kept])),
      signal
    )
    if (signal?.aborted) {
      return emptySnapshot()
    }
    const missing = unique.filter((ref) => !candidateRefs.has(ref))
    const hits: [string, Kept][] = []
    for (const [ref, kept] of candidates) {
      if (this.kept.get(ref) !== kept) {
        missing.push(ref)
        continue
      }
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
      missing.length > 0
        ? await readWorkers(this.workRuntime, missing, lineageOf, signal)
        : new Map()
    if (signal?.aborted) {
      return emptySnapshot()
    }
    let used = hits
    const [changedRefs, checked] = await this.changedSince(db, stamp, hits, signal)
    if (signal?.aborted) {
      return emptySnapshot()
    }
    if (changedRefs.size > 0) {
      const partitioned = partitionChangedHits(hits, changedRefs, workers, lineageOf)
      used = partitioned.used
      for (const [ref, worker] of await readWorkers(
        this.workRuntime,
        partitioned.rereadRefs,
        lineageOf,
        signal
      )) {
        workers.set(ref, worker)
      }
    }
    if (signal?.aborted) {
      return emptySnapshot()
    }
    const vals = includeReports ? [...workers.values()] : []
    const needsReport = (kept: Kept) =>
      kept.report === undefined || (includeReportBody && kept.bodyOmitted)
    const reportDispatchIds = includeReports
      ? [
          ...used.flatMap(([, kept]) => (needsReport(kept) ? [kept.worker.dispatchId] : [])),
          ...vals.flatMap((w) => (w?.host === 'local' ? [w.dispatchId] : []))
        ]
      : []
    const ids = vals.flatMap((w) => w?.dispatchId ?? [])
    const { reports, reasons } = await readLinkedWorkerReportsAndReasonsOffThread(
      db,
      reportDispatchIds,
      ids,
      includeReportBody,
      signal
    )
    if (signal?.aborted) {
      return emptySnapshot()
    }
    if (reports.size > 0) {
      for (const [ref, kept] of used) {
        if (!needsReport(kept) || this.kept.get(ref) !== kept) {
          continue
        }
        const report = reports.get(kept.worker.dispatchId)
        if (report === undefined) {
          continue
        }
        const remaining = KEPT_REPORT_MAX_CHARS - this.keptChars + kept.chars
        const omitBody =
          report !== null &&
          (!includeReportBody || (report.body !== null && reportLength(report) > remaining))
        const candidate = omitBody ? { subject: report.subject, body: null } : report
        const chars = reportLength(candidate)
        if (chars <= remaining) {
          this.keptChars += chars - kept.chars
          kept.report = candidate
          kept.bodyOmitted = omitBody
          kept.chars = chars
        }
      }
    }
    const { states, finished } = collectReadStatesAndFinished({
      used,
      workers,
      reports,
      reasons,
      lineageOf,
      keptChars: this.keptChars,
      maxReportChars: KEPT_REPORT_MAX_CHARS,
      includeReports,
      includeReportBody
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
            return this.keepQueue.enqueue(db, barrier, untouched, readStartSeq)
          }
        }
        return undefined
      },
      publish: (reads) =>
        publish(
          reads,
          (ref, latest) =>
            db !== this.source ||
            unscoped !== this.unscopedWrites ||
            this.dispatchWrites.hasWriteSince(latest ? [ref, latest] : [ref], readStartSeq)
        ),
      stale: async (signal) =>
        (await this.changedSince(db, checked, used, signal))[0].size > 0 ||
        this.noticeWrites.hasWriteSince(missing, noticeStartSeq) ||
        this.noticeWrites.hasWriteSince(ids, noticeStartSeq)
    }
  }

  /** Kept refs changed by a write since `stamp`, and the stamp checked at; changed ones are dropped. */
  private async changedSince(
    db: OrchestrationDb,
    stamp: string | null,
    hits: readonly (readonly [string, Kept])[],
    signal?: AbortSignal
  ): Promise<[Set<string>, string | null]> {
    const now = this.syncStamp(db)
    if (now === stamp || hits.length === 0) {
      return [new Set(), now]
    }
    const prints = await readLinkedWorkerPrintsOffThread(
      db,
      hits.map(([, kept]) => kept),
      signal
    )
    if (signal?.aborted) {
      return [new Set(), now]
    }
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
    return version === null || db !== this.source ? null : `${this.unscopedWrites}:${version}`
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
