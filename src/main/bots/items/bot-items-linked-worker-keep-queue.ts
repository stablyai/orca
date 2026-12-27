import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  printKey,
  type LinkedWorkerPrintEntry,
  type PrintedRows
} from './bot-items-linked-worker-print-reads'
import {
  finishedDispatchIds,
  prepareKeepSlice,
  type Finished,
  type KeptWorkerEntry,
  type PendingFinished
} from './bot-items-linked-worker-admission'
import type { LinkedWorkerState } from './bot-items-linked-worker-states'

export async function readLinkedWorkerPrintsOffThread(
  db: OrchestrationDb,
  kept: readonly PrintedRows[],
  signal?: AbortSignal
): Promise<Map<string, LinkedWorkerPrintEntry>> {
  if (signal?.aborted || kept.length === 0) {
    return new Map()
  }
  return orchestrationReader()
    .read(
      db,
      'linkedWorkerPrints',
      {
        kept: kept.map(({ dispatchId, resourceId }) => ({ dispatchId, resourceId }))
      },
      signal
    )
    .catch(() => new Map())
}

export async function readLinkedWorkerReportsAndReasonsOffThread(
  db: OrchestrationDb,
  reportDispatchIds: string[],
  reasonDispatchIds: string[],
  includeReportBody = true,
  signal?: AbortSignal
): Promise<{
  reports: Map<string, LinkedWorkerState['report']>
  reasons: Map<string, string>
}> {
  if (signal?.aborted || (reportDispatchIds.length === 0 && reasonDispatchIds.length === 0)) {
    return {
      reports: new Map<string, LinkedWorkerState['report']>(),
      reasons: new Map<string, string>()
    }
  }
  return orchestrationReader().read(
    db,
    'linkedWorkerReportsAndReasons',
    {
      reportDispatchIds,
      reasonDispatchIds,
      includeReportBody
    },
    signal
  )
}

export class LinkedWorkerKeepQueue {
  private pending: {
    db: OrchestrationDb
    barrier: string
    done: PromiseWithResolvers<void>
    items: Map<string, PendingFinished>
  } | null = null
  private draining = false

  constructor(
    private readonly deps: {
      getDb: () => OrchestrationDb
      barrierOf: (db: OrchestrationDb) => string | null
      stampOf: (db: OrchestrationDb) => string | null
      hasWriteSince: (ids: readonly string[], sinceSeq: number) => boolean
      alreadyKept: (entry: PendingFinished) => boolean
      getKeptChars: () => number
      onKeep: (ref: string, kept: KeptWorkerEntry) => void
      limits: { sliceSize: number; maxWorkerChars: number; maxReportChars: number }
    }
  ) {}

  reset(): void {
    this.pending?.done.resolve()
    this.pending = null
  }

  enqueue(
    db: OrchestrationDb,
    barrier: string,
    finished: readonly Finished[],
    readStartSeq: number
  ): Promise<void> {
    if (this.pending?.db !== db || this.pending.barrier !== barrier) {
      this.reset()
      this.pending = { db, barrier, items: new Map(), done: Promise.withResolvers() }
    }
    for (const item of finished) {
      const previous = this.pending.items.get(item.ref)
      if (
        item.bodyOmitted &&
        previous &&
        !previous.item.bodyOmitted &&
        previous.item.report &&
        previous.item.latestId === item.latestId &&
        previous.item.resource?.id === item.resource?.id &&
        previous.item.worker.state === item.worker.state &&
        previous.item.report.subject === item.report?.subject &&
        !this.deps.hasWriteSince(finishedDispatchIds(previous.item), previous.readStartSeq)
      ) {
        continue
      }
      this.pending.items.set(item.ref, { item, readStartSeq })
    }
    if (!this.draining) {
      this.draining = true
      setImmediate(() => void this.keepLater())
    }
    return this.pending.done.promise
  }

  private currentDb(): OrchestrationDb | null {
    try {
      return this.deps.getDb()
    } catch {
      // Quit can close the database while a deferred cache read is in flight.
      return null
    }
  }

  private async keepLater(): Promise<void> {
    try {
      await this.keepSlice()
    } catch (error) {
      this.reset()
      this.draining = false
      console.warn('[bots] items: could not keep linked workers', error)
    }
  }

  private async keepSlice(): Promise<void> {
    const pending = this.pending
    const db = this.currentDb()
    if (!pending || pending.db !== db || this.deps.barrierOf(db) !== pending.barrier) {
      this.reset()
      this.draining = false
      return
    }
    const slice = prepareKeepSlice(
      db,
      pending.items,
      this.deps.hasWriteSince,
      this.deps.alreadyKept,
      this.deps.getKeptChars,
      this.deps.limits
    )
    const preReadStamp = this.deps.stampOf(db)
    const prints = await readLinkedWorkerPrintsOffThread(
      db,
      slice.map(([, kept]) => kept)
    )
    if (this.pending !== pending) {
      if (this.pending) {
        setImmediate(() => void this.keepLater())
      } else {
        this.draining = false
      }
      return
    }
    if (
      preReadStamp !== null &&
      this.currentDb() === db &&
      this.deps.barrierOf(db) === pending.barrier
    ) {
      for (const [ref, kept, readStartSeq] of slice) {
        if (this.deps.hasWriteSince(kept.notedBy, readStartSeq)) {
          continue
        }
        const entry = prints.get(printKey(kept))
        if (entry && !entry.hasFollowUp) {
          this.deps.onKeep(ref, {
            ...kept,
            print: entry.print,
            reason: entry.reason,
            checkedAt: preReadStamp
          })
        }
      }
    }
    // A moved database or barrier ends the drain at the next turn's check.
    if (pending.items.size > 0) {
      setImmediate(() => void this.keepLater())
    } else {
      this.reset()
      this.draining = false
    }
  }
}
