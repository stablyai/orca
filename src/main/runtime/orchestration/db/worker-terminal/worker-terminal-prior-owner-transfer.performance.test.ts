import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  readAgentSenderDirtyKeys,
  readAgentSenderGeneration
} from '../../../agent-senders/runtime-agent-sender-history-triggers'
import { AgentSenderWorkerHistory } from '../../../agent-senders/runtime-agent-sender-worker-history'
import {
  AGENT_SENDER_LINEAGE_READS,
  AGENT_SENDER_PANE_BATCH_READS
} from '../../../agent-senders/runtime-agent-sender-worker-history-queries'
import '../attempt-outcome-projection'
import '../contract-constants'
import '../dispatch-row-writer'
import '../messages/mailbox-routing-page'
import { OrchestrationDb } from '../orchestration-db'

const PANE_KEY = 'tab_sender:11111111-1111-4111-8111-111111111111'
const HANDLE = 'term_sender'
const INCARNATION = 'pty:sender'
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const TOKEN_HASH = createHash('sha256').update('sender-launch').digest('hex')

const dbs: OrchestrationDb[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  vi.useRealTimers()
})

function openDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  return db
}

// Incident: reopening a retained worker transferred custody by re-inserting all H+1 prior-owner
// index entries, marking 2H+1 historical sender keys, and traversing 3H+2 reverse owner edges (#47914).
it('inserts only the outgoing owner on append and reconciles non-append writes', () => {
  const db = openDb()
  const run = db.createRun({
    objective: 'custody',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const start = () =>
    db.createStartingWorkerDispatch({
      taskSpec: 'work',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 3,
      startOptions: { agent: 'claude' }
    }).dispatch

  const owner = start()
  db.prepareStartingWorkerAuthority({
    dispatchId: owner.id,
    handle: HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: INCARNATION,
    hostScope: HOST_SCOPE,
    worktreeId: 'wt_1',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.failWorkerStart(owner.id, 'dispatch_input', 'settled')
  const resource = db.getWorkerTerminalResourceByOwner(owner.id)
  if (!resource) {
    throw new Error('Expected owned resource')
  }
  const priors = Array.from(
    { length: 1_000 },
    (_, index) => `ctx_${index.toString(16).padStart(12, '0')}`
  )
  db.db
    .prepare('UPDATE worker_terminal_resources SET prior_owner_dispatch_ids = ? WHERE id = ?')
    .run(JSON.stringify(priors), resource.id)
  db.db
    .prepare(
      'DELETE FROM worker_terminal_resource_prior_owners WHERE dispatch_id = ? AND resource_id = ?'
    )
    .run(priors[0], resource.id)

  const successor = start()
  db.transferWorkerTerminalResourceStatement({
    resourceId: resource.id,
    toDispatchId: successor.id,
    terminalHandle: HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: INCARNATION,
    hostScope: HOST_SCOPE
  })
  expect(db.getWorkerTerminalResourceFormerlyOwnedBy(owner.id)?.id).toBe(resource.id)
  // Full-array trigger re-insertion would restore the deleted historical index row on append.
  expect(db.getWorkerTerminalResourceFormerlyOwnedBy(priors[0] ?? '')).toBeUndefined()

  db.db
    .prepare('UPDATE worker_terminal_resources SET prior_owner_dispatch_ids = ? WHERE id = ?')
    .run(JSON.stringify([priors[0], owner.id]), resource.id)
  expect(db.getWorkerTerminalResourceFormerlyOwnedBy(priors[0] ?? '')?.id).toBe(resource.id)
  expect(db.getWorkerTerminalResourceFormerlyOwnedBy(priors[1] ?? '')).toBeUndefined()
})

it('retains candidate-parent sender facts across warm custody transfers at 100 and 1,000 owners', () => {
  for (const count of [100, 1_000]) {
    const db = openDb()
    const run = db.createRun({
      objective: 'senders',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const pane = {
      handle: HANDLE,
      paneKey: PANE_KEY,
      processIncarnation: INCARNATION,
      hostScope: HOST_SCOPE,
      launchTokenHash: TOKEN_HASH,
      worktreeId: 'wt_1'
    }
    const createSettled = () => {
      const dispatch = db.createStartingWorkerDispatch({
        taskSpec: 'work',
        taskRunId: run.id,
        creator: { kind: 'system' },
        maxDepth: 3,
        startOptions: { agent: 'claude' }
      }).dispatch
      db.db
        .prepare(
          `UPDATE dispatch_contexts
              SET status = 'completed', assignee_handle = ?, assignee_pane_key = ?,
                  process_incarnation = ?, host_scope = ?, launch_token_hash = ?
            WHERE id = ?`
        )
        .run(HANDLE, PANE_KEY, INCARNATION, HOST_SCOPE, TOKEN_HASH, dispatch.id)
      return dispatch.id
    }
    const priors = Array.from({ length: count }, () => createSettled())
    const owner = createSettled()
    const resource = db.createWorkerTerminalResourceStatement({
      dispatchId: owner,
      worktreeId: 'wt_1',
      terminalHandle: HANDLE,
      paneKey: PANE_KEY,
      processIncarnation: INCARNATION,
      hostScope: HOST_SCOPE,
      ownership: 'owned'
    })
    db.db
      .prepare('UPDATE worker_terminal_resources SET prior_owner_dispatch_ids = ? WHERE id = ?')
      .run(JSON.stringify(priors), resource.id)

    readAgentSenderGeneration(db, true)
    const history = new AgentSenderWorkerHistory()
    const distinctIdentities = (rows: { identity: string }[]) =>
      new Set(rows.map((row) => row.identity)).size
    const cold = { paneReads: 0, lineageReads: 0, lineageVisits: 0 }
    expect(distinctIdentities(history.read(db, [pane], cold).workers)).toBe(count + 2)
    expect(cold).toEqual({
      paneReads: 3,
      lineageReads: 2,
      lineageVisits: count + 1
    })

    const nextOwner = createSettled()
    db.db.prepare('DELETE FROM temp.agent_sender_dirty').run()
    db.transferWorkerTerminalResourceStatement({
      resourceId: resource.id,
      toDispatchId: nextOwner,
      terminalHandle: HANDLE,
      paneKey: PANE_KEY,
      processIncarnation: INCARNATION,
      hostScope: HOST_SCOPE
    })
    expect([...readAgentSenderDirtyKeys(db)].sort()).toEqual([`d:${owner}`, `p:${PANE_KEY}`])

    const warm = { paneReads: 0, lineageReads: 0, lineageVisits: 0 }
    expect(distinctIdentities(history.read(db, [pane], warm).workers)).toBe(count + 3)
    expect(warm).toEqual({
      paneReads: 3,
      lineageReads: 2,
      lineageVisits: count + 3
    })
  }
})

it('batches multi-pane cold starts, external-writer rebuilds, and mid-chain invalidations in constant SQL queries', () => {
  const db = openDb()
  const run = db.createRun({
    objective: 'batched-history',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const panes = Array.from({ length: 20 }, (_, index) => ({
    handle: `term_batch_${index}`,
    paneKey: `tab_batch_${index}:11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
    processIncarnation: `pty:batch_${index}`,
    hostScope: HOST_SCOPE,
    launchTokenHash: TOKEN_HASH,
    worktreeId: `wt_batch_${index}`
  }))

  const insertSettled = (pane: (typeof panes)[number], followUpOf: string | null = null) => {
    const dispatch = db.createStartingWorkerDispatch({
      taskSpec: 'work',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 3,
      startOptions: { agent: 'claude' }
    }).dispatch
    db.db
      .prepare(
        `UPDATE dispatch_contexts
            SET status = 'completed', assignee_handle = ?, assignee_pane_key = ?,
                process_incarnation = ?, host_scope = ?, launch_token_hash = ?,
                follow_up_of_dispatch_id = ?
          WHERE id = ?`
      )
      .run(
        pane.handle,
        pane.paneKey,
        pane.processIncarnation,
        pane.hostScope,
        pane.launchTokenHash,
        followUpOf,
        dispatch.id
      )
    return dispatch.id
  }

  let midChainDispatchId = ''
  for (const [index, pane] of panes.entries()) {
    let parentId: string | null = null
    for (let depth = 0; depth < 5; depth++) {
      parentId = insertSettled(pane, parentId)
      if (index === 0 && depth === 2) {
        midChainDispatchId = parentId
      }
    }
    db.createWorkerTerminalResourceStatement({
      dispatchId: parentId!,
      worktreeId: pane.worktreeId,
      terminalHandle: pane.handle,
      paneKey: pane.paneKey,
      processIncarnation: pane.processIncarnation,
      hostScope: pane.hostScope,
      ownership: 'owned'
    })
  }

  readAgentSenderGeneration(db, true)
  const history = new AgentSenderWorkerHistory()

  // Cold start across 20 panes x 5-deep chains = 100 dispatches runs only 3 pane + 2 lineage queries.
  const cold = { paneReads: 0, lineageReads: 0 }
  const coldResult = history.read(db, panes, cold)
  expect(cold).toEqual({ paneReads: 3, lineageReads: 2 })
  expect(history.graphSizeForTest()).toEqual({ nodes: 100, edges: 80, reverseMemberships: 0 })
  expect(
    new Set(
      coldResult.workers
        .filter((row) => row.identity.startsWith('dispatch:'))
        .map((r) => r.identity)
    ).size
  ).toBe(20)

  // Mid-chain ancestor invalidation refetches only that node + its pane and prunes now-unreachable ancestors.
  db.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = NULL WHERE id = ?')
    .run(midChainDispatchId)
  const mid = { paneReads: 0, lineageReads: 0 }
  history.read(db, panes, mid)
  expect(mid).toEqual({ paneReads: 3, lineageReads: 2 })
  expect(history.graphSizeForTest()).toEqual({ nodes: 98, edges: 78, reverseMemberships: 0 })

  // Batched queries must use indexes rather than scanning core tables.
  const sampleJson = JSON.stringify(['k1', 'k2'])
  for (const sql of [
    AGENT_SENDER_PANE_BATCH_READS.resources,
    AGENT_SENDER_PANE_BATCH_READS.assigned,
    AGENT_SENDER_PANE_BATCH_READS.attachments,
    AGENT_SENDER_LINEAGE_READS.dispatchesByIds,
    AGENT_SENDER_LINEAGE_READS.dispatchesRecursive,
    AGENT_SENDER_LINEAGE_READS.ownedResourcesByOwners
  ]) {
    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(sampleJson)
      .map((row) => String(row.detail))
      .join('\n')
    expect(plan).not.toMatch(
      /\bSCAN (?:worker_terminal_resources|dispatch_contexts|remote_dispatch_attachments)\b/
    )
  }

  // External connection: unrelated writes do zero work; watched writes rebuild in constant queries.
  const dir = mkdtempSync(join(tmpdir(), 'orca-worker-history-ext-'))
  let conn1: OrchestrationDb | undefined
  let conn2: OrchestrationDb | undefined
  try {
    const dbPath = join(dir, 'orchestration.db')
    conn1 = new OrchestrationDb(dbPath)
    conn2 = new OrchestrationDb(dbPath)
    const extRun = conn1.createRun({
      objective: 'ext',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const extPanes = panes.slice(0, 5)
    const extResources: string[] = []
    for (const pane of extPanes) {
      const d = conn1.createStartingWorkerDispatch({
        taskSpec: 'work',
        taskRunId: extRun.id,
        creator: { kind: 'system' },
        maxDepth: 2,
        startOptions: { agent: 'claude' }
      }).dispatch
      conn1.db
        .prepare(
          `UPDATE dispatch_contexts
              SET status = 'completed', assignee_handle = ?, assignee_pane_key = ?,
                  process_incarnation = ?, host_scope = ?, launch_token_hash = ?
            WHERE id = ?`
        )
        .run(pane.handle, pane.paneKey, pane.processIncarnation, pane.hostScope, TOKEN_HASH, d.id)
      const res = conn1.createWorkerTerminalResourceStatement({
        dispatchId: d.id,
        worktreeId: pane.worktreeId,
        terminalHandle: pane.handle,
        paneKey: pane.paneKey,
        processIncarnation: pane.processIncarnation,
        hostScope: pane.hostScope,
        ownership: 'owned'
      })
      extResources.push(res.id)
    }

    readAgentSenderGeneration(conn1, true)
    const extHistory = new AgentSenderWorkerHistory()
    const extCold = { paneReads: 0, lineageReads: 0 }
    extHistory.read(conn1, extPanes, extCold)
    expect(extCold).toEqual({ paneReads: 3, lineageReads: 2 })

    // Unrelated external write (messages) must not invalidate the cache.
    conn2.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type)
         VALUES ('msg_ext_1', ?, 'worker_1', 'run:1', 'note', 'hi', 'status')`
      )
      .run(extRun.id)
    const afterUnrelated = { paneReads: 0, lineageReads: 0 }
    extHistory.read(conn1, extPanes, afterUnrelated)
    expect(afterUnrelated).toEqual({ paneReads: 0, lineageReads: 0 })

    // Watched external write (custody transfer on conn2) rebuilds coherently in 3 + 2 queries.
    const nextD = conn2.createStartingWorkerDispatch({
      taskSpec: 'work2',
      taskRunId: extRun.id,
      creator: { kind: 'system' },
      maxDepth: 2,
      startOptions: { agent: 'claude' }
    }).dispatch
    conn2.db
      .prepare(
        `UPDATE dispatch_contexts
            SET status = 'completed', assignee_handle = ?, assignee_pane_key = ?,
                process_incarnation = ?, host_scope = ?, launch_token_hash = ?
          WHERE id = ?`
      )
      .run(
        extPanes[0]!.handle,
        extPanes[0]!.paneKey,
        extPanes[0]!.processIncarnation,
        extPanes[0]!.hostScope,
        TOKEN_HASH,
        nextD.id
      )
    conn2.transferWorkerTerminalResourceStatement({
      resourceId: extResources[0]!,
      toDispatchId: nextD.id,
      terminalHandle: extPanes[0]!.handle,
      paneKey: extPanes[0]!.paneKey,
      processIncarnation: extPanes[0]!.processIncarnation,
      hostScope: extPanes[0]!.hostScope
    })

    const afterWatched = { paneReads: 0, lineageReads: 0 }
    const extResult = extHistory.read(conn1, extPanes, afterWatched)
    expect(afterWatched).toEqual({ paneReads: 3, lineageReads: 2 })
    expect(extResult.workers.some((row) => row.identity === `dispatch:${nextD.id}`)).toBe(true)
  } finally {
    conn2?.close()
    conn1?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
