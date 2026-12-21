import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from './orchestration-db'
import { acquirePersistentWorkLease } from '../../persistant/persistent-work-activity'
export type PersistantWorkState =
  | 'proposed'
  | 'active'
  | 'blocked'
  | 'review'
  | 'completed'
  | 'failed'
  | 'paused'
export type PersistantWork = {
  id: string
  project: string | null
  title: string
  objective: string
  acceptance: string
  authority: string
  state: PersistantWorkState
  ownerDispatchId: string | null
  revision: number
  createdAt: number
  updatedAt: number
}
export type PersistantWorkEvidence = {
  runs: { id: string; status: string; spec: string }[]
  tasks: { id: string; status: string; title: string | null }[]
  dispatches: { id: string; status: string; taskId: string | null }[]
  decisions: { id: string; status: string; question: string }[]
  reviews: { dispatchId: string; phase: string; messageId: string }[]
}
export type PersistantWorkStoreMethods = {
  createPersistantWork(
    input: Omit<PersistantWork, 'id' | 'revision' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): PersistantWork
  getPersistantWork(id: string): PersistantWork | undefined
  listPersistantWorks(project?: string | null): PersistantWork[]
  bindPersistantWorkSession(workId: string, sessionId: string): void
  getPersistantWorkForSession(sessionId: string): PersistantWork | undefined
  getPersistantWorkEvidence(workId: string): PersistantWorkEvidence
  updatePersistantWork(
    id: string,
    expectedRevision: number,
    patch: Partial<
      Pick<
        PersistantWork,
        'objective' | 'acceptance' | 'authority' | 'state' | 'ownerDispatchId' | 'title' | 'project'
      >
    >
  ): PersistantWork
}
export const PERSISTANT_WORK_SCHEMA_SQL =
  "CREATE TABLE IF NOT EXISTS persistant_works (id TEXT PRIMARY KEY, project TEXT, title TEXT NOT NULL, objective TEXT NOT NULL, acceptance TEXT NOT NULL, authority TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('proposed','active','blocked','review','completed','failed','paused')), owner_dispatch_id TEXT, revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS persistant_work_sessions (work_id TEXT NOT NULL REFERENCES persistant_works(id) ON DELETE CASCADE, session_id TEXT NOT NULL, bound_at INTEGER NOT NULL, PRIMARY KEY(work_id,session_id), UNIQUE(session_id)); CREATE INDEX IF NOT EXISTS idx_persistant_works_project ON persistant_works(project,updated_at DESC); CREATE INDEX IF NOT EXISTS idx_persistant_work_sessions_session ON persistant_work_sessions(session_id);"
type WorkRow = {
  id: string
  project: string | null
  title: string
  objective: string
  acceptance: string
  authority: string
  state: PersistantWorkState
  owner_dispatch_id: string | null
  revision: number
  created_at: number
  updated_at: number
}

function rowToWork(row: WorkRow): PersistantWork {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    objective: row.objective,
    acceptance: row.acceptance,
    authority: row.authority,
    state: row.state,
    ownerDispatchId: row.owner_dispatch_id,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

const leaseReleases = new Map<string, () => void>()
const activeStates = new Set<PersistantWorkState>(['active', 'blocked', 'review'])
function syncLease(work: PersistantWork): void {
  const active = activeStates.has(work.state)
  if (active && !leaseReleases.has(work.id)) {
    leaseReleases.set(work.id, acquirePersistentWorkLease(work.id))
  } else if (!active) {
    leaseReleases.get(work.id)?.()
    leaseReleases.delete(work.id)
  }
}
export function restorePersistantWorkLeases(db: OrchestrationDb): void {
  const rows = db.db
    .prepare("SELECT * FROM persistant_works WHERE state IN ('active','blocked','review')")
    .all() as WorkRow[]
  for (const row of rows) {
    syncLease(rowToWork(row))
  }
}
export function attachPersistantWorkStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createPersistantWork(
      this: OrchestrationDb,
      input: Parameters<PersistantWorkStoreMethods['createPersistantWork']>[0]
    ) {
      const now = Date.now()
      // oxlint-disable-next-line prefer-template
      const id = input.id || 'work:' + randomUUID()
      this.db
        .prepare(
          'INSERT INTO persistant_works (id,project,title,objective,acceptance,authority,state,owner_dispatch_id,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?, ?,0,?,?)'
        )
        .run(
          id,
          input.project ?? null,
          input.title,
          input.objective,
          input.acceptance,
          input.authority,
          input.state,
          input.ownerDispatchId ?? null,
          now,
          now
        )
      const created = rowToWork(
        this.db.prepare('SELECT * FROM persistant_works WHERE id=?').get(id) as WorkRow
      )
      syncLease(created)
      return created
    },
    getPersistantWork(this: OrchestrationDb, id: string) {
      const row = this.db.prepare('SELECT * FROM persistant_works WHERE id=?').get(id) as
        | WorkRow
        | undefined
      return row ? rowToWork(row) : undefined
    },
    listPersistantWorks(this: OrchestrationDb, project?: string | null) {
      const rows =
        project === undefined
          ? (this.db
              .prepare('SELECT * FROM persistant_works ORDER BY updated_at DESC')
              .all() as WorkRow[])
          : (this.db
              .prepare('SELECT * FROM persistant_works WHERE project IS ? ORDER BY updated_at DESC')
              .all(project) as WorkRow[])
      return rows.map(rowToWork)
    },
    bindPersistantWorkSession(this: OrchestrationDb, workId: string, sessionId: string) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        if (!this.db.prepare('SELECT 1 FROM persistant_works WHERE id=?').get(workId)) {
          throw new Error('Unknown Persistant work')
        }
        this.db.prepare('DELETE FROM persistant_work_sessions WHERE session_id=?').run(sessionId)
        this.db
          .prepare(
            'INSERT INTO persistant_work_sessions (work_id,session_id,bound_at) VALUES (?,?,?)'
          )
          .run(workId, sessionId, Date.now())
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    },
    getPersistantWorkForSession(this: OrchestrationDb, sessionId: string) {
      const row = this.db
        .prepare(
          'SELECT w.* FROM persistant_works w JOIN persistant_work_sessions s ON s.work_id=w.id WHERE s.session_id=?'
        )
        .get(sessionId) as WorkRow | undefined
      return row ? rowToWork(row) : undefined
    },
    getPersistantWorkEvidence(this: OrchestrationDb, workId: string): PersistantWorkEvidence {
      const work = this.getPersistantWork(workId)
      if (!work?.ownerDispatchId) {
        return { runs: [], tasks: [], dispatches: [], decisions: [], reviews: [] }
      }
      const dispatches = this.db
        .prepare(
          `SELECT d.id, d.status, d.task_id AS taskId FROM dispatch_contexts d
           WHERE d.id = ? OR d.creator_dispatch_id = ? OR d.run_id IN
             (SELECT run_id FROM dispatch_contexts WHERE id = ?)`
        )
        .all(work.ownerDispatchId, work.ownerDispatchId, work.ownerDispatchId) as {
        id: string
        status: string
        taskId: string | null
      }[]
      const runIds = this.db
        .prepare(
          'SELECT DISTINCT run_id AS id FROM dispatch_contexts WHERE id = ? OR creator_dispatch_id = ?'
        )
        .all(work.ownerDispatchId, work.ownerDispatchId) as { id: string }[]
      const runs = runIds
        .map((row) => this.getCoordinatorRun(row.id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row))
        .map((row) => ({ id: row.id, status: row.status, spec: row.spec }))
      const tasks = this.db
        .prepare(
          `SELECT t.id, t.status, t.task_title AS title FROM tasks t
           WHERE t.id IN (SELECT task_id FROM dispatch_contexts WHERE id = ? OR creator_dispatch_id = ?)`
        )
        .all(work.ownerDispatchId, work.ownerDispatchId) as {
        id: string
        status: string
        title: string | null
      }[]
      const decisions = this.db
        .prepare(
          `SELECT id, status, question FROM decision_gates WHERE run_id IN
           (SELECT run_id FROM dispatch_contexts WHERE id = ? OR creator_dispatch_id = ?)`
        )
        .all(work.ownerDispatchId, work.ownerDispatchId) as {
        id: string
        status: string
        question: string
      }[]
      const reviews = this.db
        .prepare(
          `SELECT m.from_handle AS dispatchId, json_extract(m.payload, '$.phase') AS phase, m.id AS messageId
           FROM messages m WHERE m.type = 'worker_done' AND m.run_id IN
           (SELECT run_id FROM dispatch_contexts WHERE id = ? OR creator_dispatch_id = ?)
           AND json_extract(m.payload, '$.phase') LIKE 'review-%'`
        )
        .all(work.ownerDispatchId, work.ownerDispatchId) as {
        dispatchId: string
        phase: string
        messageId: string
      }[]
      return { runs, tasks, dispatches, decisions, reviews }
    },
    updatePersistantWork(
      this: OrchestrationDb,
      id: string,
      expectedRevision: number,
      patch: Parameters<PersistantWorkStoreMethods['updatePersistantWork']>[2]
    ) {
      const current = this.getPersistantWork(id)
      if (!current) {
        throw new Error('Unknown Persistant work')
      }
      if (current.revision !== expectedRevision) {
        throw new Error('Persistant work revision conflict')
      }
      const next = { ...current, ...patch, revision: current.revision + 1, updatedAt: Date.now() }
      const result = this.db
        .prepare(
          'UPDATE persistant_works SET project=?,title=?,objective=?,acceptance=?,authority=?,state=?,owner_dispatch_id=?,revision=?,updated_at=? WHERE id=? AND revision=?'
        )
        .run(
          next.project,
          next.title,
          next.objective,
          next.acceptance,
          next.authority,
          next.state,
          next.ownerDispatchId,
          next.revision,
          next.updatedAt,
          id,
          expectedRevision
        )
      if (result.changes !== 1) {
        throw new Error('Persistant work revision conflict')
      }
      const updated = this.getPersistantWork(id)!
      syncLease(updated)
      return updated
    }
  })
}
