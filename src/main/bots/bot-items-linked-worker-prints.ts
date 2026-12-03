// One batched fingerprint of the rows a finished worker's read rests on, so a kept read is checked in
// one query instead of walked again.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { batchReadTaskResults } from '../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import { readWorkerDockReasons } from '../runtime/orchestration/dock/worker-dock-read'
import type { KeptWorkerEntry } from './bot-items-linked-worker-admission'
import type { LinkedWorkerState } from './bot-items-linked-worker-states'
import type { BotWorkWorker } from './bot-work-types'
import {
  DISPATCH_CONTEXT_COLUMNS,
  TASK_COLUMNS,
  WORKER_DISPATCH_COLUMNS,
  WORKER_TERMINAL_RESOURCE_COLUMNS
} from '../runtime/orchestration/db/row-column-lists'

/** A worker's newest Dispatch and its resource. */
type PrintedRows = { dispatchId: string; resourceId: string | null }

/** Text that can be long counts by its length and ends; every other column by its value. */
const LONG_COLUMNS = new Set([
  'last_failure',
  'origin_ref',
  'chat_lineage',
  'effects',
  'residual_resources',
  'start_options',
  'last_error',
  'prior_owner_dispatch_ids',
  'resume_session',
  'spec',
  'result',
  'progress_note'
])

function rowPrint(alias: string, columns: readonly string[]): string {
  return columns
    .map((column) => {
      const value = `${alias}.${column}`
      return LONG_COLUMNS.has(column)
        ? `ifnull(length(${value}) || substr(${value}, 1, 24) || substr(${value}, -24), '~')`
        : `ifnull(${value}, '~')`
    })
    .join(' || char(31) || ')
}

// Every row a finished worker's read rests on: its newest Dispatch, worker, resource and Task, any
// resource it now owns, a follow-up that continues it, and a paired-server record of it.
const PRINT_SQL = `SELECT j.key AS i,
  (SELECT ${rowPrint('d', DISPATCH_CONTEXT_COLUMNS)} FROM dispatch_contexts d WHERE d.id = json_extract(j.value, '$.d'))
  || char(30) || ifnull((SELECT ${rowPrint('w', WORKER_DISPATCH_COLUMNS)} FROM worker_dispatches w WHERE w.dispatch_id = json_extract(j.value, '$.d')), '-')
  || char(30) || ifnull((SELECT ${rowPrint('r', WORKER_TERMINAL_RESOURCE_COLUMNS)} FROM worker_terminal_resources r WHERE r.id = json_extract(j.value, '$.r')), '-')
  || char(30) || ifnull((SELECT group_concat(o.id) FROM worker_terminal_resources o WHERE o.owner_dispatch_id = json_extract(j.value, '$.d')), '-')
  || char(30) || ifnull((SELECT ${rowPrint('t', TASK_COLUMNS)} FROM dispatch_contexts td JOIN tasks t ON t.id = td.task_id WHERE td.id = json_extract(j.value, '$.d')), '-')
  || char(30) || EXISTS(SELECT 1 FROM dispatch_contexts f WHERE f.follow_up_of_dispatch_id = json_extract(j.value, '$.d'))
  || char(30) || EXISTS(SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = json_extract(j.value, '$.d')) AS print,
  EXISTS(SELECT 1 FROM dispatch_contexts f WHERE f.follow_up_of_dispatch_id = json_extract(j.value, '$.d')) AS has_follow_up,
  (SELECT reason FROM worker_dock_facts WHERE dispatch_id = json_extract(j.value, '$.d')) AS reason
  FROM json_each(?) j`

export function printKey(kept: PrintedRows): string {
  return `${kept.dispatchId}\0${kept.resourceId ?? ''}`
}

/** Each kept worker's rows as one number, and its stop reason, in one read; a missing row reads as none. */
export function readPrints(
  db: OrchestrationDb,
  kept: readonly PrintedRows[]
): Map<string, { print: number; reason: string | null; hasFollowUp: boolean }> {
  const keys = [...new Set(kept.map(printKey))]
  if (keys.length === 0) {
    return new Map()
  }
  const asked = keys.map((key) => {
    const [d, r] = key.split('\0')
    return { d, r: r || null }
  })
  try {
    const rows = db.db.prepare(PRINT_SQL).all(JSON.stringify(asked))
    const prints = new Map<string, { print: number; reason: string | null; hasFollowUp: boolean }>()
    for (const row of rows) {
      if (typeof row.print === 'string') {
        prints.set(keys[Number(row.i)], {
          print: hashText(row.print),
          reason: typeof row.reason === 'string' ? row.reason : null,
          hasFollowUp: Number(row.has_follow_up) === 1
        })
      }
    }
    return prints
  } catch {
    return new Map()
  }
}

/** A 53-bit string hash (cyrb53): a fingerprint compares as one number, not the text it came from. */
function hashText(text: string): number {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** The dock facts' revision, which every change to them bumps; null when unreadable. */
export function dockRevision(db: OrchestrationDb): number | null {
  try {
    const row = db.db.prepare('SELECT revision FROM worker_dock_revision WHERE id = 1').get()
    return typeof row?.revision === 'number' ? row.revision : null
  } catch {
    return null
  }
}

/** SQLite's count of commits other connections made to this database; null when unreadable. */
export function dataVersion(db: OrchestrationDb): number | null {
  try {
    const row = db.db.prepare('PRAGMA data_version').get()
    return typeof row?.data_version === 'number' ? row.data_version : null
  } catch {
    return null
  }
}

/** Bound per-dispatch write sequence tracking; older sequences conservatively reject stale admission. */
const MAX_TRACKED_WRITE_SEQS = 4_096

/** Monotonic per-dispatch write log covering the full read -> deferred keep -> keepLater window. */
export class DispatchWriteSequenceTracker {
  private seq = 0
  private evictedSeq = 0
  private readonly lastSeqByDispatchId = new Map<string, number>()

  current(): number {
    return this.seq
  }

  record(dispatchId: string): void {
    this.seq += 1
    this.lastSeqByDispatchId.delete(dispatchId)
    this.lastSeqByDispatchId.set(dispatchId, this.seq)
    if (this.lastSeqByDispatchId.size > MAX_TRACKED_WRITE_SEQS) {
      const oldest = this.lastSeqByDispatchId.entries().next()
      if (!oldest.done) {
        this.lastSeqByDispatchId.delete(oldest.value[0])
        this.evictedSeq = Math.max(this.evictedSeq, oldest.value[1])
      }
    }
  }

  hasWriteSince(ids: readonly string[], sinceSeq: number): boolean {
    if (this.seq === sinceSeq) {
      return false
    }
    if (sinceSeq < this.evictedSeq) {
      return true
    }
    for (const id of ids) {
      const seq = this.lastSeqByDispatchId.get(id)
      if (seq !== undefined && seq > sinceSeq) {
        return true
      }
    }
    return false
  }
}

/** Batch-read task reports and dock reasons, or skip both when a caller only needs worker state. */
export function batchLinkedWorkerDetails(
  db: OrchestrationDb,
  used: readonly (readonly [string, KeptWorkerEntry])[],
  workers: ReadonlyMap<string, BotWorkWorker | null>,
  includeReports: boolean
): { taskResults: Map<string, LinkedWorkerState['report']>; reasons: Map<string, string> } {
  if (!includeReports) {
    return { taskResults: new Map(), reasons: new Map() }
  }
  const vals = [...workers.values()]
  const taskIds = [
    ...used.flatMap(([, k]) => (k.report === undefined ? [k.worker.taskId] : [])),
    ...vals.flatMap((w) => (w?.host === 'local' ? [w.taskId] : []))
  ]
  return {
    taskResults: batchTaskReports(db, taskIds),
    reasons: readWorkerDockReasons(
      db,
      vals.flatMap((w) => w?.dispatchId ?? [])
    )
  }
}

/** Batch-read task reports for a set of tasks in one query; unreadable DB leaves entries undefined. */
export function batchTaskReports(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, LinkedWorkerState['report']> {
  const out = new Map<string, LinkedWorkerState['report']>()
  if (taskIds.length === 0) {
    return out
  }
  try {
    const results = batchReadTaskResults(db, taskIds)
    for (const id of taskIds) {
      out.set(id, taskReport(results.get(id) ?? null))
    }
  } catch {
    // Unreadable tasks stay absent so finishedOf does not cache incomplete reads.
  }
  return out
}

/** A Task's result: a worker's `{ subject, body }` report, or plain text. */
export function taskReport(result: string | null): LinkedWorkerState['report'] {
  if (!result?.trim()) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(result)
    if (parsed && typeof parsed === 'object' && 'subject' in parsed) {
      const body = 'body' in parsed && typeof parsed.body === 'string' ? parsed.body : null
      return { subject: String(parsed.subject ?? ''), body }
    }
  } catch {
    // Plain text is its own report.
  }
  return { subject: result.trim(), body: null }
}
