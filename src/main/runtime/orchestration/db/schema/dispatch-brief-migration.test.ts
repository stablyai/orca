import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from '../../../../sqlite/sync-database'
import { afterEach, describe, expect, it } from 'vitest'
import { SCHEMA_VERSION } from '../contract-constants'
import { parseDispatchBriefContext } from '../dispatch-context/dispatch-brief'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'

const RUN_ID = 'run_legacy_local'
const ASSIGNEE_HANDLE = 'term_brief_worker'
const ASSIGNEE_PANE_KEY = 'tab:11111111-1111-4111-8111-111111111111'
const FETCHED_AT = '2026-12-04T03:00:00.000Z'

describe('v53 dispatch brief column migration and ahead-of-main schema skew', () => {
  const tempRoots: string[] = []

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function dbPath(): string {
    const root = mkdtempSync(join(tmpdir(), 'orca-brief-migration-'))
    tempRoots.push(root)
    return join(root, 'orchestration.db')
  }

  function seedActiveDispatch(path: string): { dispatchId: string } {
    const db = new OrchestrationDb(path)
    try {
      const task = db.createTask({ runId: RUN_ID, spec: 'brief migration task' })
      const dispatch = createRootDispatch(db, task.id, ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
      return { dispatchId: dispatch.id }
    } finally {
      db.close()
    }
  }

  function stripBriefColumns(raw: Database.Database): void {
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN brief_fetched_at')
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN brief_context')
  }

  function assertBriefQueriesWork(
    db: OrchestrationDb,
    dispatchId: string,
    expectedVersion: number
  ): void {
    expect(db.db.pragma('user_version', { simple: true })).toBe(expectedVersion)
    expect(db.hasColumn('dispatch_contexts', 'brief_fetched_at')).toBe(true)
    expect(db.hasColumn('dispatch_contexts', 'brief_context')).toBe(true)

    const byAssignee = db.findActiveDispatchForAssignee(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
    const byIdentity = db.getActiveDispatchForIdentity(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
    expect(byAssignee?.id).toBe(dispatchId)
    expect(byIdentity?.id).toBe(dispatchId)

    db.recordDispatchBriefContext(dispatchId, { extraSpec: 'verify brief round-trip' })
    expect(db.recordDispatchBriefFetched(dispatchId, FETCHED_AT)).toBe(FETCHED_AT)

    const refreshedByAssignee = db.findActiveDispatchForAssignee(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
    const refreshedByIdentity = db.getActiveDispatchForIdentity(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
    expect(refreshedByAssignee?.brief_fetched_at).toBe(FETCHED_AT)
    expect(parseDispatchBriefContext(refreshedByAssignee?.brief_context)).toEqual({
      extraSpec: 'verify brief round-trip'
    })
    expect(refreshedByIdentity?.brief_fetched_at).toBe(FETCHED_AT)
    expect(parseDispatchBriefContext(refreshedByIdentity?.brief_context)).toEqual({
      extraSpec: 'verify brief round-trip'
    })
  }

  it('opens a fresh database with v53 brief columns and working brief queries', () => {
    const path = dbPath()
    const db = new OrchestrationDb(path)
    try {
      const task = db.createTask({ runId: RUN_ID, spec: 'fresh task' })
      const dispatch = createRootDispatch(db, task.id, ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
      assertBriefQueriesWork(db, dispatch.id, SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  it('upgrades a stamped v52 database and runs both brief queries', () => {
    const path = dbPath()
    const { dispatchId } = seedActiveDispatch(path)
    const raw = new Database(path)
    try {
      stripBriefColumns(raw)
      raw.pragma('user_version = 52')
    } finally {
      raw.close()
    }

    const db = new OrchestrationDb(path)
    try {
      assertBriefQueriesWork(db, dispatchId, SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  it('opens a database stamped v53 by main without losing existing brief state', () => {
    const path = dbPath()
    const { dispatchId } = seedActiveDispatch(path)
    const first = new OrchestrationDb(path)
    try {
      first.recordDispatchBriefContext(dispatchId, { coordinatorHandle: 'coord_1' })
      first.recordDispatchBriefFetched(dispatchId, FETCHED_AT)
    } finally {
      first.close()
    }

    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
      const row = reopened.findActiveDispatchForAssignee(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
      expect(row?.brief_fetched_at).toBe(FETCHED_AT)
      expect(parseDispatchBriefContext(row?.brief_context)).toEqual({
        coordinatorHandle: 'coord_1'
      })
      const byIdentity = reopened.getActiveDispatchForIdentity(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)
      expect(byIdentity?.brief_fetched_at).toBe(FETCHED_AT)
    } finally {
      reopened.close()
    }
  })

  it('adds missing brief columns to a database stamped v54 with acts_for without lowering user_version', () => {
    const path = dbPath()
    const { dispatchId } = seedActiveDispatch(path)
    const raw = new Database(path)
    try {
      stripBriefColumns(raw)
      raw.exec('ALTER TABLE dispatch_contexts ADD COLUMN acts_for TEXT')
      raw
        .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
        .run('person_alice', dispatchId)
      raw.pragma('user_version = 54')
    } finally {
      raw.close()
    }

    const db = new OrchestrationDb(path)
    try {
      assertBriefQueriesWork(db, dispatchId, 54)
      expect(db.hasColumn('dispatch_contexts', 'acts_for')).toBe(true)
      expect(
        db.db.prepare('SELECT acts_for FROM dispatch_contexts WHERE id = ?').get(dispatchId)
      ).toEqual({ acts_for: 'person_alice' })
    } finally {
      db.close()
    }

    // Reopening again stays idempotent and keeps user_version at 54.
    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.db.pragma('user_version', { simple: true })).toBe(54)
      expect(
        reopened.getActiveDispatchForIdentity(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)?.brief_fetched_at
      ).toBe(FETCHED_AT)
      expect(
        reopened.db.prepare('SELECT acts_for FROM dispatch_contexts WHERE id = ?').get(dispatchId)
      ).toEqual({ acts_for: 'person_alice' })
    } finally {
      reopened.close()
    }
  })

  it('adds missing brief columns to a database stamped v55 with acts_for and starter_person without lowering user_version', () => {
    const path = dbPath()
    const { dispatchId } = seedActiveDispatch(path)
    const raw = new Database(path)
    try {
      stripBriefColumns(raw)
      raw.exec('ALTER TABLE dispatch_contexts ADD COLUMN acts_for TEXT')
      raw.exec('ALTER TABLE dispatch_contexts ADD COLUMN starter_person TEXT')
      raw.exec('ALTER TABLE coordinator_runs ADD COLUMN starter_person TEXT')
      raw
        .prepare('UPDATE dispatch_contexts SET acts_for = ?, starter_person = ? WHERE id = ?')
        .run('person_alice', 'person_bob', dispatchId)
      raw.pragma('user_version = 55')
    } finally {
      raw.close()
    }

    const db = new OrchestrationDb(path)
    try {
      assertBriefQueriesWork(db, dispatchId, 55)
      expect(db.hasColumn('dispatch_contexts', 'acts_for')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'starter_person')).toBe(true)
      expect(db.hasColumn('coordinator_runs', 'starter_person')).toBe(true)
      expect(
        db.db
          .prepare('SELECT acts_for, starter_person FROM dispatch_contexts WHERE id = ?')
          .get(dispatchId)
      ).toEqual({ acts_for: 'person_alice', starter_person: 'person_bob' })
    } finally {
      db.close()
    }

    // Reopening again stays idempotent and keeps user_version at 55.
    const reopened = new OrchestrationDb(path)
    try {
      expect(reopened.db.pragma('user_version', { simple: true })).toBe(55)
      expect(
        reopened.getActiveDispatchForIdentity(ASSIGNEE_HANDLE, ASSIGNEE_PANE_KEY)?.brief_fetched_at
      ).toBe(FETCHED_AT)
      expect(
        reopened.db
          .prepare('SELECT acts_for, starter_person FROM dispatch_contexts WHERE id = ?')
          .get(dispatchId)
      ).toEqual({ acts_for: 'person_alice', starter_person: 'person_bob' })
    } finally {
      reopened.close()
    }
  })
})
