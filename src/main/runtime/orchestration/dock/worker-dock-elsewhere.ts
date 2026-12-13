// A chat's Other chats rows: work running in chats it handed work to by mail. Read-only summaries
// per owning chat; Stop, Clear and approvals stay with the chat that started the workers.
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  WORKER_DOCK_UNVERIFIED_READY_MS,
  type WorkerDockElsewhereEntry
} from '../../../../shared/orchestration/dock/worker-dock'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import { workerDockSourceSessions } from './worker-dock-source'
import type { WorkerDockActivity } from './worker-dock-activity'
import { readWorkerDockElsewhereActivity } from './worker-dock-elsewhere-activity'
import {
  WORKER_DOCK_RELATION_WINDOW_MS,
  workerDockRelationCountsUntilSql
} from './worker-dock-delegations'

/** The roster's aging rule for a ready worker: with its activity known and not live, it is
 *  unverified, and leaves the list a day after its last change. Shared with the chat's own roster. */
export function workerDockReadyUnverified(
  activity: ReadonlyMap<string, WorkerDockActivity> | undefined,
  live: WorkerDockActivity | undefined
): boolean {
  return (
    activity !== undefined &&
    (!live || live.state === 'unavailable' || live.state === 'unexpected' || live.exited === true)
  )
}

type Candidate = {
  source: string
  lastAt: number
  dispatchId: string
  state: string
  changedAt: number | null
  /** Where it runs: a resumed worker moves to another pane while it stays ready. */
  binding: string
}

/** Running workers of the chats `?` handed work to that its relations count (before aging). */
export const WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL = `SELECT d.target, d.last_at, f.dispatch_id, f.state, f.changed_at,
         c.assignee_pane_key, c.assignee_handle, c.process_incarnation
       FROM worker_dock_delegations d
       LEFT JOIN bot_request_outcomes o ON o.message_id = d.message_id
       JOIN worker_dock_facts f INDEXED BY worker_dock_source_state_time
         ON f.source = d.target AND f.state IN ('starting', 'ready', 'stopping')
       JOIN worker_dispatches w ON w.dispatch_id = f.dispatch_id
       LEFT JOIN dispatch_contexts c ON c.id = f.dispatch_id
       WHERE d.source = ? AND d.target <> d.source
         AND unixepoch(w.created_at) * 1000 <= ${workerDockRelationCountsUntilSql('d', 'o.ended_at')}`

/** Running workers of the chats `source` handed work to that its relations count (before aging). */
function readCandidates(db: OrchestrationDb, source: string): Candidate[] {
  return db.db
    .prepare(WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL)
    .all(source)
    .map((row) => ({
      source: String(row.target),
      lastAt: Number(row.last_at),
      dispatchId: String(row.dispatch_id),
      state: String(row.state),
      changedAt: typeof row.changed_at === 'number' ? row.changed_at : null,
      binding: JSON.stringify([
        row.assignee_pane_key ?? null,
        row.assignee_handle ?? null,
        row.process_incarnation ?? null
      ])
    }))
}

/** Each owning chat's counted ready workers: what phase one refreshes before counting. */
export function workerDockElsewhereReadyCandidates(
  db: OrchestrationDb,
  source: string
): Map<string, string[]> {
  const byOwner = new Map<string, string[]>()
  for (const row of readCandidates(db, source)) {
    if (row.state === 'ready') {
      const ids = byOwner.get(row.source) ?? []
      ids.push(row.dispatchId)
      byOwner.set(row.source, ids)
    }
  }
  return byOwner
}

/** What the rows depend on in the database: relation times and the counted workers' states, aging
 *  times and pane bindings. A stream compares it after an unrelated change before re-reading. */
export function workerDockElsewhereSignature(db: OrchestrationDb, source: string): string {
  return signatureOf(readCandidates(db, source))
}

function signatureOf(candidates: readonly Candidate[]): string {
  return JSON.stringify(
    candidates
      .map((row) => [row.source, row.lastAt, row.dispatchId, row.state, row.changedAt, row.binding])
      .sort((a, b) => String(a[2]).localeCompare(String(b[2])))
  )
}

export type WorkerDockElsewhereRead = {
  elsewhere: WorkerDockElsewhereEntry[]
  /** A relation young enough that new work can still count: the island keeps watching. */
  relations: boolean
  /** A counted ready worker not shown (aged out unverified, or idle): its pane stays watched, so a
   *  recovery or a new turn shows it. */
  hasUnverifiedElsewhere: boolean
  nextExpiry?: number
  /** Every counted worker (before aging), mapped to its owning chat. */
  counted: { source: string; dispatchId: string }[]
  /** Counted ready workers per owning chat, aged-out ones included: the panes to keep watching. */
  ready: Map<string, string[]>
  /** `workerDockElsewhereSignature` of what this read counted. */
  signature: string
  /** Sessions of the owning chats' lineages: a change to one renames or moves a row. */
  sessions: Set<string>
}

function sessionFacts(source: string): { sessionId: string; title?: string; workspaceId?: string } {
  const sessionId = workerDockSourceSessions(source).at(-1) ?? source
  let record: ReturnType<NonNullable<ReturnType<typeof readAgentSessionRecordStore>>['getRecord']>
  try {
    record = readAgentSessionRecordStore()?.getRecord(sessionId) ?? null
  } catch {
    record = null
  }
  const title = record?.conversationName?.trim()
  const workspaceId = record?.location.workspaceId
  return {
    sessionId,
    ...(title ? { title } : {}),
    ...(workspaceId ? { workspaceId } : {})
  }
}

export function readWorkerDockElsewhere(
  db: OrchestrationDb,
  source: string,
  now = Date.now()
): WorkerDockElsewhereRead {
  const candidates = readCandidates(db, source)
  const newest = db.db
    .prepare('SELECT max(last_at) AS at FROM worker_dock_delegations WHERE source = ?')
    .get(source)
  const newestAt = typeof newest?.at === 'number' ? newest.at : null
  const watchUntil = newestAt === null ? null : newestAt + WORKER_DOCK_RELATION_WINDOW_MS
  const relations = watchUntil !== null && watchUntil > now
  let nextExpiry = relations ? (watchUntil ?? undefined) : undefined
  let hasUnverifiedElsewhere = false
  const ready = new Map<string, string[]>()
  const groups = new Map<string, { lastAt: number; ids: Set<string> }>()
  for (const row of candidates) {
    if (row.state === 'ready') {
      const ids = ready.get(row.source) ?? []
      ids.push(row.dispatchId)
      ready.set(row.source, ids)
      const activity = readWorkerDockElsewhereActivity(db, source, row.source)
      const live = activity?.get(row.dispatchId)
      // Its pane says its turn is done: not counted as running, but its pane stays watched, so a
      // new turn shows it again.
      if (live?.state === 'idle') {
        hasUnverifiedElsewhere = true
        continue
      }
      if (workerDockReadyUnverified(activity, live)) {
        const expires = (row.changedAt ?? 0) + WORKER_DOCK_UNVERIFIED_READY_MS
        if (expires <= now) {
          hasUnverifiedElsewhere = true
          continue
        }
        nextExpiry = Math.min(nextExpiry ?? expires, expires)
      }
    }
    const group = groups.get(row.source) ?? { lastAt: row.lastAt, ids: new Set<string>() }
    group.lastAt = Math.max(group.lastAt, row.lastAt)
    group.ids.add(row.dispatchId)
    groups.set(row.source, group)
  }
  const elsewhere = [...groups]
    .sort(([a, left], [b, right]) => right.lastAt - left.lastAt || a.localeCompare(b))
    .map(([owner, group]) => ({ source: owner, running: group.ids.size, ...sessionFacts(owner) }))
  return {
    elsewhere,
    relations,
    hasUnverifiedElsewhere,
    ...(nextExpiry !== undefined ? { nextExpiry } : {}),
    counted: candidates.map((row) => ({ source: row.source, dispatchId: row.dispatchId })),
    ready,
    signature: signatureOf(candidates),
    sessions: new Set(elsewhere.flatMap((row) => workerDockSourceSessions(row.source)))
  }
}
