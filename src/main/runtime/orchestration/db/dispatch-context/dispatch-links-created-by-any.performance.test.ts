// Fleet-scale stall fix (#51981): DISPATCH_LINKS_CREATED_BY_ANY_SQL previously used a 4-way UNION that built
// four temp B-tree sorts over all joined columns on Electron main. Guards UNION ALL plan and dedupe.
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../orchestration-db'
import { DISPATCH_LINKS_CREATED_BY_ANY_SQL } from './dispatch-context-store'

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

    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${DISPATCH_LINKS_CREATED_BY_ANY_SQL}`)
      .all(JSON.stringify([session1]), JSON.stringify(['tab-1:leaf-1']))
      .map((row) => String(row.detail ?? ''))

    expect(plan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)
    expect(plan.some((line) => line.includes('MERGE (UNION)'))).toBe(false)
    expect(plan.some((line) => line.includes('SCAN d'))).toBe(false)
    expect(plan.some((line) => line.includes('SCAN rd'))).toBe(false)
    expect(
      plan.some((line) => line.includes('USING INDEX idx_dispatch_creator_orca_session_id'))
    ).toBe(true)
    expect(
      plan.some((line) => line.includes('USING INDEX idx_dispatch_creator_pane_session'))
    ).toBe(true)
    expect(
      plan.some((line) => line.includes('USING INDEX idx_remote_dispatches_creator_session'))
    ).toBe(true)
    expect(
      plan.some((line) => line.includes('USING INDEX idx_remote_dispatches_creator_pane_session'))
    ).toBe(true)

    // Branches 2 & 4 covering check: evaluating creator_pane_key + creator_orca_session_id NOT IN
    // resolves solely from the partial covering indexes without touching table rows.
    const coveringPlan = (sql: string) =>
      db.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(JSON.stringify([session1]), JSON.stringify(['tab-1:leaf-1']))
        .map((row) => String(row.detail ?? ''))

    expect(
      coveringPlan(`
        SELECT rowid FROM dispatch_contexts
        WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
          AND (creator_orca_session_id IS NULL OR creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))
      `).some((line) => line.includes('USING COVERING INDEX idx_dispatch_creator_pane_session'))
    ).toBe(true)
    expect(
      coveringPlan(`
        SELECT rowid FROM remote_dispatches
        WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
          AND (creator_orca_session_id IS NULL OR creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))
      `).some((line) =>
        line.includes('USING COVERING INDEX idx_remote_dispatches_creator_pane_session')
      )
    ).toBe(true)

    // Leading-column compatibility: single-column creator_pane_key lookups still use both indexes.
    expect(
      db.db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT rowid FROM dispatch_contexts WHERE creator_pane_key = ?'
        )
        .all('tab-1:leaf-1')
        .map((row) => String(row.detail ?? ''))
        .some((line) => line.includes('USING COVERING INDEX idx_dispatch_creator_pane_session'))
    ).toBe(true)
    expect(
      db.db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT rowid FROM remote_dispatches WHERE creator_pane_key = ?'
        )
        .all('tab-1:leaf-1')
        .map((row) => String(row.detail ?? ''))
        .some((line) =>
          line.includes('USING COVERING INDEX idx_remote_dispatches_creator_pane_session')
        )
    ).toBe(true)

    // Correctness control: returns each matching dispatch once (local + remote) and short-circuits empty inputs.
    const links = db.listDispatchLinksCreatedByAny({
      orcaSessionIds: [session1],
      paneKeys: ['tab-1:leaf-1']
    })
    expect(links.map((link) => link.id).sort()).toEqual(
      [bothId, paneOnlyId, remoteBothId, sessionOnlyId].sort()
    )
    expect(
      db
        .listDispatchLinksCreatedByAny({ orcaSessionIds: [], paneKeys: ['tab-1:leaf-1'] })
        .map((link) => link.id)
        .sort()
    ).toEqual([bothId, paneOnlyId, remoteBothId].sort())
    expect(db.listDispatchLinksCreatedByAny({ orcaSessionIds: [], paneKeys: [] })).toEqual([])
  })
})
