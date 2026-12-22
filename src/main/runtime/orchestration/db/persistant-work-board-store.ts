import type { OrchestrationDb } from './orchestration-db'
import { persistantRows } from './persistant-sql-rows'
import { rowToWork, type PersistantWorkEvidence, type WorkRow } from './persistant-work-store'
import type {
  PersistantWorkBoardGroup,
  PersistantWorkBoardItem,
  PersistantWorkState,
  PersistantManagementSummary
} from '../../../../shared/orchestration/persistant-work-board'

type DispatchRow = {
  id: string
  status: string
  task_id: string | null
  assignee_handle: string | null
  assignee_orca_session_id: string | null
  progress_note: string | null
  progress_updated_at: string | null
  completed_at: string | null
  created_at: string
  task_title: string | null
  task_result: string | null
}

/** SQLite datetime('now') text is UTC without a zone marker. */
function sqliteTime(value: string | null): number {
  if (!value) {
    return 0
  }
  const parsed = Date.parse(`${value.replace(' ', 'T')}Z`)
  return Number.isFinite(parsed) ? parsed : 0
}

function firstLine(text: string, limit = 160): string {
  const line = text.trim().split('\n')[0]?.trim() ?? ''
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

function parseOptions(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

// The linked dispatches, every worker they started, and every follow-up sent to them.
const WORK_DISPATCHES_SQL = `
  WITH linked AS (SELECT dispatch_id FROM persistant_work_dispatches WHERE work_id = ?)
  SELECT d.id, d.status, d.task_id, d.assignee_handle, d.assignee_orca_session_id,
         d.progress_note, d.progress_updated_at, d.completed_at, d.created_at,
         t.task_title, t.result AS task_result
  FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
  WHERE d.id IN linked OR d.creator_dispatch_id IN linked OR d.follow_up_of_dispatch_id IN linked
  ORDER BY d.created_at`

const RUNNING = new Set(['pending', 'dispatched'])
const FAILED = new Set(['failed', 'circuit_broken'])

function workDispatches(db: OrchestrationDb, workId: string): DispatchRow[] {
  return persistantRows<DispatchRow>(db, WORK_DISPATCHES_SQL, workId)
}

function taskIdsOf(dispatches: DispatchRow[]): string[] {
  return [...new Set(dispatches.flatMap((d) => (d.task_id ? [d.task_id] : [])))]
}

function decisionsFor<T>(
  db: OrchestrationDb,
  columns: string,
  taskIds: string[],
  pending: boolean
) {
  if (taskIds.length === 0) {
    return []
  }
  return persistantRows<T>(
    db,
    `SELECT ${columns} FROM decision_gates
     WHERE task_id IN (${taskIds.map(() => '?').join(',')})${pending ? " AND status = 'pending'" : ''}
     ORDER BY created_at`,
    ...taskIds
  )
}

function latestProgress(dispatches: DispatchRow[]): { text: string; at: number } | null {
  let best: { text: string; at: number } | null = null
  for (const d of dispatches) {
    const candidates = [
      { text: d.progress_note, at: sqliteTime(d.progress_updated_at) },
      { text: d.task_result, at: sqliteTime(d.completed_at) }
    ]
    for (const c of candidates) {
      const text = c.text ? firstLine(c.text) : ''
      if (text && (!best || c.at >= best.at)) {
        best = { text, at: c.at }
      }
    }
  }
  return best
}

/** Group by what the person has to do, not by the stored label alone. */
export function boardGroup(
  state: PersistantWorkState,
  workers: { total: number; running: number; failed: number },
  decisionCount: number
): PersistantWorkBoardGroup {
  if (decisionCount > 0 || state === 'blocked' || state === 'failed') {
    return 'needs-you'
  }
  if (workers.running > 0) {
    return 'running'
  }
  if (workers.failed > 0) {
    return 'needs-you'
  }
  if (state === 'completed' || (workers.total > 0 && state !== 'paused')) {
    return 'done'
  }
  return 'running'
}

export type PersistantWorkBoardMethods = {
  getPersistantWorkEvidence(workId: string): PersistantWorkEvidence
  getPersistantWorkBoard(): PersistantWorkBoardItem[]
  getPersistantManagementSummary(): PersistantManagementSummary
}

export function attachPersistantWorkBoard(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getPersistantWorkEvidence(this: OrchestrationDb, workId: string): PersistantWorkEvidence {
      const dispatches = workDispatches(this, workId)
      const tasks = new Map<string, PersistantWorkEvidence['tasks'][number]>()
      for (const d of dispatches) {
        if (d.task_id && !tasks.has(d.task_id)) {
          tasks.set(d.task_id, {
            id: d.task_id,
            status: d.status,
            title: d.task_title,
            result: d.task_result
          })
        }
      }
      return {
        tasks: [...tasks.values()],
        dispatches: dispatches.map((d) => ({
          id: d.id,
          status: d.status,
          taskId: d.task_id,
          assignee: d.assignee_handle,
          sessionId: d.assignee_orca_session_id
        })),
        decisions: decisionsFor<PersistantWorkEvidence['decisions'][number]>(
          this,
          'id, status, question, resolution',
          taskIdsOf(dispatches),
          false
        ),
        authorityEvents: persistantRows<{
          id: string
          action: string
          reason: string
          requested_by: string | null
          created_at: number
        }>(
          this,
          'SELECT id, action, reason, requested_by, created_at FROM persistant_work_authority_events WHERE work_id=? ORDER BY created_at DESC',
          workId
        ).map((event) => ({
          id: event.id,
          action: event.action,
          reason: event.reason,
          requestedBy: event.requested_by,
          createdAt: event.created_at
        }))
      }
    },
    getPersistantWorkBoard(this: OrchestrationDb): PersistantWorkBoardItem[] {
      const works = persistantRows<WorkRow>(
        this,
        "SELECT * FROM persistant_works WHERE state != 'archived' ORDER BY updated_at DESC LIMIT 200"
      ).map(rowToWork)
      const sessions = new Map<string, string[]>()
      for (const row of persistantRows<{ work_id: string; session_id: string }>(
        this,
        'SELECT work_id, session_id FROM persistant_work_sessions ORDER BY bound_at DESC'
      )) {
        sessions.set(row.work_id, [...(sessions.get(row.work_id) ?? []), row.session_id])
      }
      return works.map((work) => {
        const dispatches = workDispatches(this, work.id)
        const workers = {
          total: dispatches.length,
          running: dispatches.filter((d) => RUNNING.has(d.status)).length,
          failed: dispatches.filter((d) => FAILED.has(d.status)).length
        }
        const decisions = decisionsFor<{ id: string; question: string; options: string }>(
          this,
          'id, question, options',
          taskIdsOf(dispatches),
          true
        ).map((r) => ({ id: r.id, question: r.question, options: parseOptions(r.options) }))
        const progress = latestProgress(dispatches)
        return {
          work,
          group: boardGroup(work.state, workers, decisions.length),
          sessionIds: sessions.get(work.id) ?? [],
          workers,
          progress,
          decisions,
          evidence: this.getPersistantWorkEvidence(work.id),
          lastActivityAt: Math.max(
            work.updatedAt,
            progress?.at ?? 0,
            ...dispatches.map((d) => sqliteTime(d.created_at))
          )
        }
      })
    },
    getPersistantManagementSummary(this: OrchestrationDb): PersistantManagementSummary {
      const items = this.getPersistantWorkBoard()
      const now = Date.now()
      const staleAfter = 24 * 60 * 60 * 1000
      type Attention = PersistantManagementSummary['topAttention'][number]
      const attention: Attention[] = items.flatMap<Attention>((item) => {
        if (item.decisions.length > 0) {
          return [
            {
              workId: item.work.id,
              title: item.work.title,
              reason: 'decision' as const,
              lastActivityAt: item.lastActivityAt
            }
          ]
        }
        if (item.workers.failed > 0 || item.work.state === 'failed') {
          return [
            {
              workId: item.work.id,
              title: item.work.title,
              reason: 'failed' as const,
              lastActivityAt: item.lastActivityAt
            }
          ]
        }
        if (item.work.state === 'blocked') {
          return [
            {
              workId: item.work.id,
              title: item.work.title,
              reason: 'blocked' as const,
              lastActivityAt: item.lastActivityAt
            }
          ]
        }
        if (item.work.state === 'active' && now - item.lastActivityAt >= staleAfter) {
          return [
            {
              workId: item.work.id,
              title: item.work.title,
              reason: 'stale' as const,
              lastActivityAt: item.lastActivityAt
            }
          ]
        }
        return []
      })
      return {
        generatedAt: now,
        total: items.length,
        running: items.filter((item) => item.group === 'running').length,
        needsYou: items.filter((item) => item.group === 'needs-you').length,
        blocked: items.filter((item) => item.work.state === 'blocked').length,
        failed: items.filter((item) => item.work.state === 'failed' || item.workers.failed > 0)
          .length,
        completed: items.filter((item) => item.group === 'done').length,
        stale: attention.filter((item) => item.reason === 'stale').length,
        topAttention: attention.sort((a, b) => a.lastActivityAt - b.lastActivityAt).slice(0, 8)
      }
    }
  })
}
