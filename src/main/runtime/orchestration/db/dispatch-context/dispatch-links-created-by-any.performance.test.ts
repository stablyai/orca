// Fleet-scale stall fix (#51981): DISPATCH_LINKS_CREATED_BY_ANY_SQL previously used a 4-way UNION that built
// four temp B-tree sorts over all joined columns on Electron main. Guards UNION ALL plan and dedupe.
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../orchestration-db'
import { DISPATCH_LINKS_CREATED_BY_ANY_SQL } from './dispatch-context-store'
import {
  DISPATCH_LINKS_CREATED_BY_PANES_SQL,
  DISPATCH_LINKS_CREATED_BY_SESSIONS_SQL
} from './dispatch-links-by-id'

describe('listDispatchLinksCreatedByAny performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('avoids temp B-tree UNION sorts and still deduplicates overlapping session/pane creators', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const session1 = createOrcaSessionId(randomUUID)
    const sessionOther = createOrcaSessionId(randomUUID)
    const run = db.createRun({
      objective: 'perf-fixture',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: null
    })
    const makeDispatch = (
      idx: number,
      creatorSession: OrcaSessionId | null,
      creatorPane: string | null
    ) => {
      const task = db.createTask({ runId: run.id, spec: `task-${idx}` })
      const d = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `worker-${idx}`,
        creator: {
          kind: 'terminal',
          handle: 'coord',
          ...(creatorPane ? { paneKey: creatorPane } : {}),
          ...(creatorSession ? { orcaSessionId: creatorSession } : {})
        },
        maxDepth: 4
      })
      return d.id
    }

    const bothId = makeDispatch(1, session1, 'tab-1:leaf-1')
    const sessionOnlyId = makeDispatch(2, session1, null)
    const paneOnlyId = makeDispatch(3, null, 'tab-1:leaf-1')
    makeDispatch(4, sessionOther, 'tab-other:leaf-other')

    // Also seed an overlapping remote_dispatches row to cover branches 3 & 4.
    const remoteTask = db.createTask({ runId: run.id, spec: 'remote-task' })
    const remoteBothId = 'ctx_remote_both'
    db.db
      .prepare(
        `INSERT INTO remote_dispatches
           (dispatch_id, conversation_id, run_id, environment_id, task_id, status, creator_orca_session_id, creator_pane_key)
         VALUES (?, 'conv-1', ?, 'env-1', ?, 'dispatched', ?, ?)`
      )
      .run(remoteBothId, run.id, remoteTask.id, session1, 'tab-1:leaf-1')

    for (const [sql, params] of [
      [
        DISPATCH_LINKS_CREATED_BY_ANY_SQL,
        [JSON.stringify([session1]), JSON.stringify(['tab-1:leaf-1'])]
      ],
      [DISPATCH_LINKS_CREATED_BY_SESSIONS_SQL, [JSON.stringify([session1])]],
      [DISPATCH_LINKS_CREATED_BY_PANES_SQL, [JSON.stringify(['tab-1:leaf-1'])]]
    ] as const) {
      const plan = db.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((row) => String(row.detail ?? ''))
      expect(plan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)
      expect(plan.some((line) => line.includes('MERGE (UNION)'))).toBe(false)
    }

    const captureSql = <T>(fn: () => T): { result: T; sql: string } => {
      let capturedSql = ''
      const realPrepare = db.db.prepare.bind(db.db)
      const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
        capturedSql = sql
        return realPrepare(sql)
      })
      try {
        return { result: fn(), sql: capturedSql }
      } finally {
        spy.mockRestore()
      }
    }

    // Correctness control: returns each matching dispatch once (local + remote) and short-circuits empty inputs.
    const links = db.listDispatchLinksCreatedByAny({
      orcaSessionIds: [session1],
      paneKeys: ['tab-1:leaf-1']
    })
    expect(links.map((link) => link.id).sort()).toEqual(
      [bothId, paneOnlyId, remoteBothId, sessionOnlyId].sort()
    )

    const sessionOnly = captureSql(() =>
      db.listDispatchLinksCreatedByAny({ orcaSessionIds: [session1], paneKeys: [] })
    )
    expect(sessionOnly.result.map((link) => link.id).sort()).toEqual(
      [bothId, remoteBothId, sessionOnlyId].sort()
    )
    expect(sessionOnly.sql.match(/UNION ALL/g)).toHaveLength(1)
    expect(sessionOnly.sql).not.toContain('NOT IN (SELECT value FROM json_each')
    expect(sessionOnly.sql).not.toContain('d.creator_pane_key IN')

    const paneOnly = captureSql(() =>
      db.listDispatchLinksCreatedByAny({ orcaSessionIds: [], paneKeys: ['tab-1:leaf-1'] })
    )
    expect(paneOnly.result.map((link) => link.id).sort()).toEqual(
      [bothId, paneOnlyId, remoteBothId].sort()
    )
    expect(paneOnly.sql.match(/UNION ALL/g)).toHaveLength(1)
    expect(paneOnly.sql).not.toContain('NOT IN (SELECT value FROM json_each')
    expect(paneOnly.sql).not.toContain('d.creator_orca_session_id IN')

    expect(db.listDispatchLinksCreatedByAny({ orcaSessionIds: [], paneKeys: [] })).toEqual([])
  })
})
