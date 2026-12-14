import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import { OrchestrationDb } from '../db/orchestration-db'
import { resolveChartPreambleContext } from './chart-preamble'
import { assertHierarchyGroupSendAllowed } from './chart-group-send-policy'
import { assertHierarchySendAllowed } from './chart-topology-policy'
import { assertHierarchyWorkerStartAllowed } from './chart-worker-start-policy'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'

const openDbs: OrchestrationDb[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
})

function setupHierarchyRun() {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)

  const blueprint: OrchestrationChartBlueprint = {
    schemaVersion: 1,
    id: 'chart_hier',
    slug: 'hier-team',
    name: 'Hierarchy Team',
    shape: 'hierarchy',
    scope: 'profile',
    seats: [
      {
        id: 'director',
        role: 'Engineering Director',
        agentId: 'codex',
        brief: 'Own architecture.',
        workspaceMode: 'current',
        position: { x: 200, y: 0 }
      },
      {
        id: 'manager',
        role: 'Backend Manager',
        agentId: 'claude',
        brief: 'Coordinate backend.',
        workspaceMode: 'new-child',
        position: { x: 100, y: 150 }
      },
      {
        id: 'lead_b',
        role: 'Standalone Lead',
        agentId: 'gemini',
        brief: 'Finish directly.',
        workspaceMode: 'new-child',
        chainEndsHere: true,
        position: { x: 350, y: 150 }
      },
      {
        id: 'worker_a',
        role: 'API Worker',
        agentId: 'claude',
        brief: 'Build endpoints.',
        workspaceMode: 'new-child',
        position: { x: 0, y: 300 }
      },
      {
        id: 'worker_b',
        role: 'DB Worker',
        agentId: 'codex',
        brief: 'Write migrations.',
        workspaceMode: 'new-child',
        position: { x: 200, y: 300 }
      },
      {
        id: 'worker_c',
        role: 'Leaf QA',
        agentId: 'codex',
        brief: 'Verify lead B.',
        workspaceMode: 'new-child',
        position: { x: 350, y: 300 }
      }
    ],
    edges: [
      { id: 'e_dm', source: 'director', target: 'manager', kind: 'manages' },
      { id: 'e_dl', source: 'director', target: 'lead_b', kind: 'manages' },
      { id: 'e_ma', source: 'manager', target: 'worker_a', kind: 'manages' },
      { id: 'e_mb', source: 'manager', target: 'worker_b', kind: 'manages' },
      { id: 'e_lc', source: 'lead_b', target: 'worker_c', kind: 'manages' }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }

  const run = db.createRun({
    objective: 'Deliver v2 API',
    coordinatorHandle: 'chart_coord_hier-team',
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({ runId: run.id, chartId: blueprint.id, blueprint })

  const tDir = db.createTask({ runId: run.id, spec: 'Director task' })
  const tMgr = db.createTask({ runId: run.id, parentId: tDir.id, spec: 'Manager task' })
  const tLeadB = db.createTask({ runId: run.id, parentId: tDir.id, spec: 'Lead B task' })
  const tWa = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Worker A task' })
  const tWb = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Worker B task' })
  const tWc = db.createTask({ runId: run.id, parentId: tLeadB.id, spec: 'Worker C task' })

  const dDir = db.createDispatchContext({
    taskId: tDir.id,
    assigneeHandle: 'term_dir',
    assigneePaneKey: 'tab_dir:11111111-1111-4111-8111-111111111111',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  const dMgr = db.createDispatchContext({
    taskId: tMgr.id,
    assigneeHandle: 'term_mgr',
    assigneePaneKey: 'tab_mgr:11111111-1111-4111-8111-111111111112',
    creator: {
      kind: 'terminal',
      handle: 'term_dir',
      paneKey: 'tab_dir:11111111-1111-4111-8111-111111111111'
    },
    maxDepth: 10
  })
  const dLeadB = db.createDispatchContext({
    taskId: tLeadB.id,
    assigneeHandle: 'term_leadb',
    assigneePaneKey: 'tab_lb:11111111-1111-4111-8111-111111111113',
    creator: {
      kind: 'terminal',
      handle: 'term_dir',
      paneKey: 'tab_dir:11111111-1111-4111-8111-111111111111'
    },
    maxDepth: 10
  })
  const dWa = db.createDispatchContext({
    taskId: tWa.id,
    assigneeHandle: 'term_wa',
    assigneePaneKey: 'tab_wa:11111111-1111-4111-8111-111111111114',
    creator: {
      kind: 'terminal',
      handle: 'term_mgr',
      paneKey: 'tab_mgr:11111111-1111-4111-8111-111111111112'
    },
    maxDepth: 10
  })
  const dWb = db.createDispatchContext({
    taskId: tWb.id,
    assigneeHandle: 'term_wb',
    assigneePaneKey: 'tab_wb:11111111-1111-4111-8111-111111111115',
    creator: {
      kind: 'terminal',
      handle: 'term_mgr',
      paneKey: 'tab_mgr:11111111-1111-4111-8111-111111111112'
    },
    maxDepth: 10
  })

  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'director',
    taskId: tDir.id,
    dispatchId: dDir.id,
    agentHandle: 'term_dir',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'manager',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'term_mgr',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'lead_b',
    taskId: tLeadB.id,
    dispatchId: dLeadB.id,
    agentHandle: 'term_leadb',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'worker_a',
    taskId: tWa.id,
    dispatchId: dWa.id,
    agentHandle: 'term_wa',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'worker_b',
    taskId: tWb.id,
    dispatchId: dWb.id,
    agentHandle: 'term_wb',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'worker_c',
    taskId: tWc.id,
    status: 'waiting'
  })

  return { db, run, blueprint, tDir, tMgr, tLeadB, tWa, tWb, tWc, dDir, dMgr, dLeadB, dWa, dWb }
}

it('permits manager->subordinate and upward report routing while blocking sibling/skip-level/run bypasses', () => {
  const { db, run, tMgr, tWa, tWb, dDir, dMgr, dWa, dWb } = setupHierarchyRun()

  // Manager -> direct subordinate allowed
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_dir',
      senderDispatchId: dDir.id,
      to: `dispatch:${dMgr.id}`,
      messageType: 'dispatch'
    })
  ).not.toThrow()
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, {
      runId: run.id,
      creatorDispatch: dMgr,
      targetTaskId: tWa.id
    })
  ).not.toThrow()

  // Subordinate -> direct manager upward reports allowed
  for (const type of ['worker_done', 'escalation', 'question', 'status', 'reply']) {
    expect(() =>
      assertHierarchySendAllowed(db, {
        runId: run.id,
        fromHandle: 'term_wa',
        senderDispatchId: dWa.id,
        to: `dispatch:${dMgr.id}`,
        messageType: type
      })
    ).not.toThrow()
  }

  // Subordinate -> direct manager downward command refused
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: 'term_mgr',
      messageType: 'dispatch'
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  // Sibling -> sibling refused
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: `dispatch:${dWb.id}`,
      messageType: 'status'
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  // Skip-level up & skip-level down refused
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: 'term_dir',
      messageType: 'question'
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_dir',
      senderDispatchId: dDir.id,
      to: 'term_wa',
      messageType: 'dispatch'
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  // Subordinate bypassing active manager directly to run:<id> refused
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: `run:${run.id}`,
      messageType: 'worker_done'
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  // Director starting skip-level worker task refused; leaf starting worker refused
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, {
      runId: run.id,
      creatorDispatch: dDir,
      targetTaskId: tWb.id
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, {
      runId: run.id,
      creatorDispatch: dWa,
      targetTaskId: tMgr.id
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  expect(db.listChartRefusals(run.id).length).toBeGreaterThanOrEqual(7)
})

it('enforces chainEndsHere, allows orphaned-branch run escalation, and populates preamble role context', () => {
  const { db, run, tMgr, tWa, tWc, dMgr, dLeadB, dWa } = setupHierarchyRun()

  // chainEndsHere blocks spawning even a declared direct subordinate while allowing worker_done settlement;
  // an unflagged manager starting its declared direct subordinate task succeeds as the control.
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, {
      runId: run.id,
      creatorDispatch: dLeadB,
      targetTaskId: tWc.id
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, {
      runId: run.id,
      creatorDispatch: dMgr,
      targetTaskId: tWa.id
    })
  ).not.toThrow()
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_leadb',
      senderDispatchId: dLeadB.id,
      to: `run:${run.id}`,
      messageType: 'worker_done'
    })
  ).not.toThrow()

  // Orphaned branch (manager failed / vacant) can escalate directly to run:<id>
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'manager',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'term_mgr',
    status: 'failed'
  })
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: `run:${run.id}`,
      messageType: 'escalation'
    })
  ).not.toThrow()

  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'manager',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'term_mgr',
    status: 'vacant'
  })
  expect(() =>
    assertHierarchySendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      to: `run:${run.id}`,
      messageType: 'question'
    })
  ).not.toThrow()

  // Preamble context lookup returns hierarchy roles cleanly
  const mgrContext = resolveChartPreambleContext(db, run.id, tMgr.id)
  expect(mgrContext).toMatchObject({
    chartName: 'Hierarchy Team',
    shape: 'hierarchy',
    seatId: 'manager',
    managerSeat: { seatId: 'director' },
    subordinateSeats: [{ seatId: 'worker_a' }, { seatId: 'worker_b' }]
  })
})

it('uses O(1) bypass on non-chart runs without querying run blueprints', () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const run = db.createRun({
    objective: 'Plain orchestration',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'pane_coord'
  })
  const taskA = db.createTask({ runId: run.id, spec: 'Task A' })
  const dispatchA = db.createDispatchContext({
    taskId: taskA.id,
    assigneeHandle: 'term_a',
    creator: { kind: 'system' },
    maxDepth: 10
  })

  expect(db.hasAnyRunBlueprints()).toBe(false)
  const spy = vi.spyOn(db, 'getRunBlueprint')
  assertHierarchySendAllowed(db, {
    runId: run.id,
    fromHandle: 'term_a',
    senderDispatchId: dispatchA.id,
    to: 'term_b',
    messageType: 'status'
  })
  assertHierarchyWorkerStartAllowed(db, {
    runId: run.id,
    creatorDispatch: dispatchA
  })
  expect(spy).not.toHaveBeenCalled()
})

it('blocks hierarchy group broadcasts and derives live manager failure from worker_dispatches', async () => {
  const { db, run, blueprint, tMgr, dMgr, dWa, dWb } = setupHierarchyRun()

  expect(() =>
    assertHierarchyGroupSendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      groupAddress: '@all',
      messageType: 'status',
      recipients: [{ to: `dispatch:${dWb.id}`, runId: run.id }]
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  expect(() =>
    assertHierarchyGroupSendAllowed(db, {
      runId: run.id,
      fromHandle: 'term_wa',
      senderDispatchId: dWa.id,
      groupAddress: '@worktree:other',
      messageType: 'status',
      recipients: [{ to: 'outside_terminal' }]
    })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))
  expect(db.listChartRefusals(run.id).length).toBeGreaterThanOrEqual(2)

  // Real RPC harness verify: crashed manager worker_dispatches enables fallback & promotion even if binding.status stayed 'running'.
  const harness = createOrchestrationRpcHarness()
  const rpcState = harness.setup(false)
  try {
    const hRun = rpcState.db.createRun({
      objective: 'Live status derivation',
      coordinatorHandle: 'chart_coord_hier-team',
      coordinatorPaneKey: null
    })
    rpcState.db.saveRunBlueprintSnapshot({ runId: hRun.id, chartId: blueprint.id, blueprint })
    const hDir = rpcState.db.createTask({ runId: hRun.id, spec: 'Dir' })
    const hMgr = rpcState.db.createTask({ runId: hRun.id, parentId: hDir.id, spec: 'Mgr' })
    const hWa = rpcState.db.createTask({ runId: hRun.id, parentId: hMgr.id, spec: 'Wa' })
    const dHDir = rpcState.db.createDispatchContext({
      taskId: hDir.id,
      assigneeHandle: 'h_dir',
      creator: { kind: 'system' },
      maxDepth: 10
    })
    const { dispatch: dHMgr } = rpcState.db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: hMgr.id,
      startOptions: { agent: 'codex' }
    })
    rpcState.db.prepareStartingWorkerAuthority({
      dispatchId: dHMgr.id,
      handle: 'h_mgr',
      paneKey: 'tab_hm:44444444-4444-4444-8444-444444444444',
      processIncarnation: 'runtime_test:h_mgr:1',
      worktreeId: 'wt_root',
      effects: [],
      setupState: 'not_applicable'
    })
    rpcState.db.markWorkerDispatchReady(dHMgr.id)
    const dHWa = rpcState.db.createDispatchContext({
      taskId: hWa.id,
      assigneeHandle: 'h_wa',
      creator: { kind: 'system' },
      maxDepth: 10
    })
    rpcState.db.upsertSeatBinding({
      runId: hRun.id,
      seatId: 'director',
      taskId: hDir.id,
      dispatchId: dHDir.id,
      agentHandle: 'h_dir',
      status: 'running'
    })
    rpcState.db.upsertSeatBinding({
      runId: hRun.id,
      seatId: 'manager',
      taskId: hMgr.id,
      dispatchId: dHMgr.id,
      agentHandle: 'h_mgr',
      status: 'running'
    })
    rpcState.db.upsertSeatBinding({
      runId: hRun.id,
      seatId: 'worker_a',
      taskId: hWa.id,
      dispatchId: dHWa.id,
      agentHandle: 'h_wa',
      status: 'running'
    })

    // Crashed worker process without binding status mutation
    rpcState.db.failDispatch(dHMgr.id, 'Process exited unexpectedly', { workerProcessExited: true })
    expect(rpcState.db.getSeatBinding(hRun.id, 'manager')?.status).toBe('running')

    expect(() =>
      assertHierarchySendAllowed(rpcState.db, {
        runId: hRun.id,
        fromHandle: 'h_wa',
        senderDispatchId: dHWa.id,
        to: `run:${hRun.id}`,
        messageType: 'escalation'
      })
    ).not.toThrow()

    await expect(
      harness.call(
        'orchestration.chartSeatPromote',
        { runId: hRun.id, seatId: 'worker_a' },
        { runtime: rpcState.runtime, caller: { kind: 'desktop' } }
      )
    ).resolves.toMatchObject({ promoted: true, previousManagerSeatId: 'manager' })
  } finally {
    harness.cleanup()
  }
  expect(tMgr.id).toBeTruthy()
  expect(dMgr.id).toBeTruthy()
})
