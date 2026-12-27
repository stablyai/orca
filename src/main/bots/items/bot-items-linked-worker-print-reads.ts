// Kept-worker fingerprint and report reads that run on the orchestration reader thread as well as main.
// Kept free of the cache-revision module and Zod so the reader worker's graph stays small.
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'
import {
  batchReadCompactDispatchResults,
  batchReadDispatchResults,
  type CompactDispatchResultRow
} from '../../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import { sharedTaskResultSql } from '../../runtime/orchestration/db/dispatch-context/dispatch-worker-result'
import type { LinkedWorkerState } from './bot-items-linked-worker-states'
import {
  DISPATCH_CONTEXT_COLUMNS,
  WORKER_DISPATCH_COLUMNS,
  WORKER_TERMINAL_RESOURCE_COLUMNS
} from '../../runtime/orchestration/db/row-column-lists'

/** A worker's newest Dispatch and its resource. */
export type PrintedRows = { dispatchId: string; resourceId: string | null }
export type LinkedWorkerPrintEntry = { print: number; reason: string | null; hasFollowUp: boolean }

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
      const value =
        alias === 't' && column === 'result'
          ? `(${sharedTaskResultSql('t.result')})`
          : `${alias}.${column}`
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
  || char(30) || ifnull((SELECT ${rowPrint('t', ['spec', 'task_title', 'display_name', 'result'])} FROM dispatch_contexts td JOIN tasks t ON t.id = td.task_id WHERE td.id = json_extract(j.value, '$.d')), '-')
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
  db: OrchestrationDbConnection,
  kept: readonly PrintedRows[]
): Map<string, LinkedWorkerPrintEntry> {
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

/** Batch-read task reports for a set of tasks in one query; unreadable DB leaves entries undefined. */
export function batchDispatchReports(
  db: OrchestrationDbConnection,
  dispatchIds: readonly string[],
  includeReportBody = true
): Map<string, LinkedWorkerState['report']> {
  const out = new Map<string, LinkedWorkerState['report']>()
  try {
    if (includeReportBody) {
      const results = batchReadDispatchResults(db, dispatchIds)
      for (const id of dispatchIds) {
        out.set(id, taskReport(results.get(id) ?? null))
      }
    } else {
      const results = batchReadCompactDispatchResults(db, dispatchIds)
      for (const id of dispatchIds) {
        out.set(id, compactTaskReport(results.get(id)))
      }
    }
  } catch {
    // Unreadable tasks stay absent so finishedOf does not cache incomplete reads.
  }
  return out
}

function compactTaskReport(row: CompactDispatchResultRow | undefined): LinkedWorkerState['report'] {
  if (!row || row.subjectType === null) {
    return row?.plainResult?.trim() ? { subject: row.plainResult.trim(), body: null } : null
  }
  switch (row.subjectType) {
    case 'text':
      return { subject: typeof row.subjectValue === 'string' ? row.subjectValue : '', body: null }
    case 'null':
      return { subject: '', body: null }
    case 'true':
    case 'false':
      return { subject: row.subjectType, body: null }
    case 'integer':
    case 'real':
      return { subject: String(row.subjectValue ?? ''), body: null }
    case 'array':
    case 'object':
      if (typeof row.subjectValue === 'string') {
        try {
          return { subject: String(JSON.parse(row.subjectValue) ?? ''), body: null }
        } catch {
          return { subject: row.subjectValue, body: null }
        }
      }
      return { subject: '', body: null }
    default:
      return row.plainResult?.trim() ? { subject: row.plainResult.trim(), body: null } : null
  }
}

/** A worker's `{ subject, body }` report, or plain text. */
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
