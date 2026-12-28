import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  clearUndecidedGoneWorker,
  listUndecidedGoneWorkersForRun,
  readWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { reconsiderWorkerRest } from '../../workers/turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../../workers/turn-stops/worker-turn-stop-report'

const GONE_REDRIVE_CHUNK_LIMIT = 25

export type RunCoordinatorBindRedriveDeps = {
  isCurrentDb: (db: OrchestrationDb) => boolean
  isShuttingDown: () => boolean
  getReportDeps: () => WorkerTurnStopReportDeps
  notifyWorkerReport: (handle: string, type: string, committedEscalationId?: string) => void
}

/** Re-drives retained gone reports and pending worker mail when a Run binds a coordinator. */
export class RunCoordinatorBindRedrive {
  private readonly queuedSet = new Set<string>()
  private readonly queue: string[] = []
  private readonly cursors = new Map<string, string>()
  private scheduled = false

  constructor(private readonly deps: RunCoordinatorBindRedriveDeps) {}

  reset(): void {
    this.queuedSet.clear()
    this.queue.length = 0
    this.cursors.clear()
    this.scheduled = false
  }

  schedule(db: OrchestrationDb, runId: string): void {
    if (!this.deps.isCurrentDb(db) || this.deps.isShuttingDown()) {
      return
    }
    this.cursors.delete(runId)
    if (!this.queuedSet.has(runId)) {
      this.queuedSet.add(runId)
      this.queue.push(runId)
    }
    if (this.scheduled) {
      return
    }
    this.scheduled = true
    const pump = () => {
      if (!this.deps.isCurrentDb(db)) {
        return
      }
      this.scheduled = false
      if (this.deps.isShuttingDown()) {
        this.reset()
        return
      }
      const nextRunId = this.queue.shift()
      if (!nextRunId) {
        return
      }
      this.queuedSet.delete(nextRunId)
      if (this.redriveChunk(db, nextRunId) && !this.queuedSet.has(nextRunId)) {
        this.queuedSet.add(nextRunId)
        this.queue.push(nextRunId)
      }
      if (this.queue.length > 0 && !this.scheduled) {
        this.scheduled = true
        setImmediate(pump)
      }
    }
    queueMicrotask(pump)
  }

  private redriveChunk(db: OrchestrationDb, runId: string): boolean {
    if (!this.deps.isCurrentDb(db) || this.deps.isShuttingDown()) {
      this.cursors.delete(runId)
      return false
    }
    const mailbox = `run:${runId}`
    const notified = new Map<string, { type: string; id?: string }>()
    try {
      const cursor = this.cursors.get(runId) ?? ''
      const pendingReport = cursor ? null : firstPendingRunReport(db, mailbox)
      const coalescedDeps: WorkerTurnStopReportDeps = {
        ...this.deps.getReportDeps(),
        notify: (handle, type, id) => {
          if (!notified.has(handle)) {
            notified.set(handle, { type, id })
          }
        }
      }
      const dispatches = listUndecidedGoneWorkersForRun(db, runId, GONE_REDRIVE_CHUNK_LIMIT, cursor)
      for (const dispatchId of dispatches) {
        if (!reconsiderWorkerRest(db, dispatchId, coalescedDeps)) {
          const presence = readWorkerPresence(db, dispatchId)
          if (
            !presence ||
            presence.presence !== 'gone' ||
            presence.report === null ||
            !db.dispatches.getDispatchContextById(dispatchId)
          ) {
            clearUndecidedGoneWorker(db, dispatchId)
          }
        }
      }
      if (pendingReport && !notified.has(mailbox)) {
        notified.set(mailbox, pendingReport)
      }
      if (dispatches.length === GONE_REDRIVE_CHUNK_LIMIT) {
        this.cursors.set(runId, dispatches.at(-1)!)
        return true
      }
      this.cursors.delete(runId)
      return false
    } catch (error) {
      this.cursors.delete(runId)
      console.warn(
        '[orchestration] failed to redrive Run reports after coordinator bind',
        runId,
        error
      )
      return false
    } finally {
      for (const [handle, mail] of notified) {
        try {
          this.deps.notifyWorkerReport(handle, mail.type, mail.id)
        } catch (error) {
          console.warn(
            '[orchestration] waking coordinator after bind redrive failed',
            handle,
            error
          )
        }
      }
    }
  }
}

function firstPendingRunReport(db: OrchestrationDb, mailbox: string) {
  // One wake covers the batch. Prefer an escalation so it keeps its retry id.
  const row = db.db
    .prepare(
      `SELECT id, type FROM messages INDEXED BY idx_messages_native_direct_work
        WHERE to_handle = ?
          AND type IN ('escalation', 'worker_done')
          AND read = 0
          AND delivered_at IS NULL
          AND delivery_contract <> 'audit_only'
        ORDER BY type
        LIMIT 1`
    )
    .get(mailbox)
  if (row?.type === 'escalation' && typeof row.id === 'string') {
    return { type: row.type, id: row.id }
  }
  return row?.type === 'worker_done' ? { type: row.type } : null
}
