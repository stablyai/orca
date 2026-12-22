import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from './orchestration-db'
import { persistantRow, persistantRows } from './persistant-sql-rows'
import {
  PERSISTANT_WORK_STATES,
  type PersistantWork,
  type PersistantWorkBoardGroup,
  type PersistantWorkBoardItem,
  type PersistantWorkState
} from '../../../../shared/orchestration/persistant-work-board'

export type {
  PersistantWork,
  PersistantWorkBoardGroup,
  PersistantWorkBoardItem,
  PersistantWorkState
}

export type PersistantWorkEvidence = {
  tasks: { id: string; status: string; title: string | null; result: string | null }[]
  dispatches: {
    id: string
    status: string
    taskId: string | null
    assignee: string | null
    sessionId: string | null
  }[]
  decisions: { id: string; status: string; question: string; resolution: string | null }[]
  authorityEvents: {
    id: string
    action: string
    reason: string
    requestedBy: string | null
    createdAt: number
  }[]
}

export type PersistantWorkStoreMethods = {
  createPersistantWork(
    input: Omit<PersistantWork, 'id' | 'revision' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): PersistantWork
  getPersistantWork(id: string): PersistantWork | undefined
  listPersistantWorks(project?: string | null): PersistantWork[]
  bindPersistantWorkSession(workId: string, sessionId: string): void
  linkPersistantWorkDispatch(workId: string, dispatchId: string): void
  getPersistantWorkForSession(sessionId: string): PersistantWork | undefined
  getPersistantWorkForDispatch(dispatchId: string): PersistantWork | undefined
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
  recordPersistantAuthorityEvent(input: {
    workId: string
    action: string
    reason: string
    requestedBy?: string | null
  }): void
}

const STATE_CHECK = PERSISTANT_WORK_STATES.map((s) => `'${s}'`).join(',')

export const PERSISTANT_WORK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS persistant_works (
  id TEXT PRIMARY KEY,
  project TEXT,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  authority TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (${STATE_CHECK})),
  owner_dispatch_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS persistant_work_sessions (
  work_id TEXT NOT NULL REFERENCES persistant_works(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  bound_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, session_id),
  UNIQUE (session_id)
);
-- A dispatch belongs to at most one work; its sub-workers and follow-ups are found through it.
CREATE TABLE IF NOT EXISTS persistant_work_dispatches (
  work_id TEXT NOT NULL REFERENCES persistant_works(id) ON DELETE CASCADE,
  dispatch_id TEXT NOT NULL PRIMARY KEY,
  linked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_persistant_works_project ON persistant_works(project, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_persistant_work_sessions_session ON persistant_work_sessions(session_id);
CREATE INDEX IF NOT EXISTS idx_persistant_work_dispatches_work ON persistant_work_dispatches(work_id);
CREATE TABLE IF NOT EXISTS persistant_work_authority_events (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES persistant_works(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  requested_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_persistant_work_authority_events_work
  ON persistant_work_authority_events(work_id, created_at DESC);
`

export type WorkRow = {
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

export function rowToWork(row: WorkRow): PersistantWork {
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

export function attachPersistantWorkStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createPersistantWork(
      this: OrchestrationDb,
      input: Parameters<PersistantWorkStoreMethods['createPersistantWork']>[0]
    ) {
      const now = Date.now()
      const id = input.id || `work:${randomUUID()}`
      this.db
        .prepare(
          'INSERT INTO persistant_works (id,project,title,objective,acceptance,authority,state,owner_dispatch_id,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,0,?,?)'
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
      return this.getPersistantWork(id)!
    },
    getPersistantWork(this: OrchestrationDb, id: string) {
      const row = persistantRow<WorkRow>(this, 'SELECT * FROM persistant_works WHERE id=?', id)
      return row ? rowToWork(row) : undefined
    },
    listPersistantWorks(this: OrchestrationDb, project?: string | null) {
      const rows =
        project === undefined
          ? persistantRows<WorkRow>(this, 'SELECT * FROM persistant_works ORDER BY updated_at DESC')
          : persistantRows<WorkRow>(
              this,
              'SELECT * FROM persistant_works WHERE project IS ? ORDER BY updated_at DESC',
              project
            )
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
    linkPersistantWorkDispatch(this: OrchestrationDb, workId: string, dispatchId: string) {
      const work = this.getPersistantWork(workId)
      if (!work) {
        throw new Error('Unknown Persistant work')
      }
      this.db
        .prepare(
          'INSERT OR REPLACE INTO persistant_work_dispatches (work_id,dispatch_id,linked_at) VALUES (?,?,?)'
        )
        .run(workId, dispatchId, Date.now())
      // The first worker leads; later ones are listed through the link table.
      const patch: Parameters<PersistantWorkStoreMethods['updatePersistantWork']>[2] = {}
      if (!work.ownerDispatchId) {
        patch.ownerDispatchId = dispatchId
      }
      if (work.state === 'proposed' || work.state === 'completed' || work.state === 'archived') {
        patch.state = 'active'
      }
      if (Object.keys(patch).length > 0) {
        this.updatePersistantWork(workId, work.revision, patch)
      }
    },
    getPersistantWorkForSession(this: OrchestrationDb, sessionId: string) {
      const row = persistantRow<WorkRow>(
        this,
        'SELECT w.* FROM persistant_works w JOIN persistant_work_sessions s ON s.work_id=w.id WHERE s.session_id=?',
        sessionId
      )
      return row ? rowToWork(row) : undefined
    },
    getPersistantWorkForDispatch(this: OrchestrationDb, dispatchId: string) {
      const row = persistantRow<WorkRow>(
        this,
        'SELECT w.* FROM persistant_works w JOIN persistant_work_dispatches d ON d.work_id=w.id WHERE d.dispatch_id=?',
        dispatchId
      )
      return row ? rowToWork(row) : undefined
    },
    recordPersistantAuthorityEvent(
      this: OrchestrationDb,
      input: Parameters<PersistantWorkStoreMethods['recordPersistantAuthorityEvent']>[0]
    ) {
      if (!this.getPersistantWork(input.workId)) {
        throw new Error('Unknown Persistant work')
      }
      this.db
        .prepare(
          'INSERT INTO persistant_work_authority_events (id,work_id,action,reason,requested_by,created_at) VALUES (?,?,?,?,?,?)'
        )
        .run(
          `authority:${randomUUID()}`,
          input.workId,
          input.action,
          input.reason,
          input.requestedBy ?? null,
          Date.now()
        )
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
      if (patch.state === 'completed') {
        const dispatches = persistantRows<{ status: string }>(
          this,
          'SELECT d.status FROM dispatch_contexts d JOIN persistant_work_dispatches p ON p.dispatch_id=d.id WHERE p.work_id=?',
          id
        )
        if (dispatches.length === 0) {
          throw new Error('Persistant work cannot complete without execution evidence')
        }
        if (
          dispatches.some((dispatch) =>
            ['pending', 'dispatched', 'starting'].includes(dispatch.status)
          )
        ) {
          throw new Error('Persistant work cannot complete while workers are still running')
        }
        if (dispatches.some((dispatch) => ['failed', 'circuit_broken'].includes(dispatch.status))) {
          throw new Error('Persistant work cannot complete while a worker has failed')
        }
        if (
          /(?:review|independent|verify|\u590d\u6838|\u72ec\u7acb|\u5ba1\u67e5)/i.test(
            `${current.objective}\n${current.acceptance}`
          ) &&
          !persistantRows<{ start_options: string }>(
            this,
            `SELECT d.start_options FROM dispatch_contexts d
             JOIN persistant_work_dispatches p ON p.dispatch_id=d.id
             WHERE p.work_id=?`,
            id
          ).some((dispatch) => {
            try {
              return JSON.parse(dispatch.start_options).reviewBeforeDone === true
            } catch {
              return false
            }
          })
        ) {
          throw new Error('Persistant work cannot complete without an independent review')
        }
        const pendingDecision = persistantRow<{ id: string }>(
          this,
          `SELECT g.id FROM decision_gates g
           JOIN dispatch_contexts d ON d.task_id=g.task_id
           JOIN persistant_work_dispatches p ON p.dispatch_id=d.id
           WHERE p.work_id=? AND g.status='pending' LIMIT 1`,
          id
        )
        if (pendingDecision) {
          throw new Error('Persistant work cannot complete with an unresolved decision')
        }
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
      return this.getPersistantWork(id)!
    }
  })
}
