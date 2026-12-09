import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { assertHelperStartScope } from '../../rpc/methods/orchestration/worker/start/admission/worker-start-authority'
import { OrchestrationDb } from '../db/orchestration-db'
import { buildChartRunSnapshot } from './chart-run-read-model'
import { assertHierarchyWorkerStartAllowed } from './chart-worker-start-policy'

const openDbs: OrchestrationDb[] = []
let activeHarness: ReturnType<typeof createOrchestrationRpcHarness> | undefined

afterEach(async () => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  if (activeHarness) {
    await activeHarness.cleanup()
    activeHarness = undefined
  }
})

function makeHierarchyBlueprint(opts?: {
  chainEndsOnWorkerA?: boolean
}): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: 'chart_h_runtime',
    slug: 'hier-runtime',
    name: 'Hierarchy Runtime',
    shape: 'hierarchy',
    scope: 'profile',
    seats: [
      {
        id: 'director',
        role: 'Director',
        agentId: 'codex',
        brief: 'Lead.',
        workspaceMode: 'current',
        position: { x: 200, y: 0 }
      },
      {
        id: 'manager',
        role: 'Manager',
        agentId: 'claude',
        brief: 'Manage.',
        workspaceMode: 'current',
        position: { x: 200, y: 150 }
      },
      {
        id: 'worker_a',
        role: 'Worker A',
        agentId: 'claude',
        brief: 'Build A.',
        workspaceMode: 'current',
        ...(opts?.chainEndsOnWorkerA ? { chainEndsHere: true } : {}),
        position: { x: 100, y: 300 }
      },
      {
        id: 'worker_b',
        role: 'Worker B',
        agentId: 'codex',
        brief: 'Build B.',
        workspaceMode: 'current',
        position: { x: 300, y: 300 }
      }
    ],
    edges: [
      { id: 'e_dm', source: 'director', target: 'manager', kind: 'manages' },
      { id: 'e_ma', source: 'manager', target: 'worker_a', kind: 'manages' },
      { id: 'e_mb', source: 'manager', target: 'worker_b', kind: 'manages' }
    ],
    updatedAt: '2026-12-09T00:00:00.000Z'
  }
}

it('admits first launch of declared subordinate task while blocking untracked manager starts and foreign tasks', () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const bp = makeHierarchyBlueprint()
  const run = db.createRun({
    objective: 'Admit subordinate first launch',
    coordinatorHandle: 'chart_coord_hier-runtime',
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({ runId: run.id, chartId: bp.id, blueprint: bp })

  const tDir = db.createTask({ runId: run.id, spec: 'Dir' })
  const tMgr = db.createTask({ runId: run.id, parentId: tDir.id, spec: 'Mgr' })
  const tWa = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Wa' })
  const tUnrelated = db.createTask({ runId: run.id, spec: 'Unrelated' })

  const dMgr = db.createDispatchContext({
    taskId: tMgr.id,
    assigneeHandle: 'term_mgr',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'manager',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'term_mgr',
    status: 'running'
  })
  db.upsertSeatBinding({ runId: run.id, seatId: 'worker_a', taskId: tWa.id, status: 'waiting' })

  // Manager starting pre-created unstarted direct subordinate task succeeds
  expect(() => assertHelperStartScope(db, dMgr, { task: tWa, params: {} })).not.toThrow()

  // Untracked --spec manager start (no targetTaskId) is refused
  expect(() =>
    assertHierarchyWorkerStartAllowed(db, { runId: run.id, creatorDispatch: dMgr })
  ).toThrowError(expect.objectContaining({ code: 'hierarchy_routing_refused' }))

  // Unrelated unstarted task still fails ordinary helper custody check
  expect(() => assertHelperStartScope(db, dMgr, { task: tUnrelated, params: {} })).toThrowError(
    expect.objectContaining({ code: 'task_not_found' })
  )

  // Once tWa already has a dispatch from another creator, first-launch admission no longer bypasses custody
  db.createDispatchContext({
    taskId: tWa.id,
    assigneeHandle: 'term_other',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  expect(() => assertHelperStartScope(db, dMgr, { task: tWa, params: {} })).toThrowError(
    expect.objectContaining({ code: 'task_not_found' })
  )
})

it('blocks dispatch:<peer> self-mail bypass, routes rebound worker_done to manager, and preserves terminal/promote/worktree safety', async () => {
  activeHarness = createOrchestrationRpcHarness()
  const { runtime, db } = activeHarness.setup(false)
  const bp = makeHierarchyBlueprint({ chainEndsOnWorkerA: true })
  const run = db.createRun({
    objective: 'Hierarchy RPC hardening',
    coordinatorHandle: 'chart_coord_hier-runtime',
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({
    runId: run.id,
    chartId: bp.id,
    blueprint: bp,
    launchWorktreeId: 'ws_ok'
  })

  const tDir = db.createTask({ runId: run.id, spec: 'Dir' })
  const tMgr = db.createTask({ runId: run.id, parentId: tDir.id, spec: 'Mgr' })
  const tWa = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Wa' })
  const tWb = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Wb' })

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
    creator: { kind: 'terminal', handle: 'term_dir' },
    maxDepth: 10
  })
  // Simulate a seat rebound by system (creator_dispatch_id = null)
  const dWa = db.createDispatchContext({
    taskId: tWa.id,
    assigneeHandle: 'term_wa',
    assigneePaneKey: 'tab_wa:11111111-1111-4111-8111-111111111113',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  const dWb = db.createDispatchContext({
    taskId: tWb.id,
    assigneeHandle: 'term_wb',
    assigneePaneKey: 'tab_wb:11111111-1111-4111-8111-111111111114',
    creator: { kind: 'terminal', handle: 'term_mgr' },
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

  // CR-12: Worker B messaging dispatch:<Worker A> cannot spoof self-mail via routing.dispatchId
  await expect(
    activeHarness.call(
      'orchestration.send',
      {
        from: 'term_wb',
        to: `dispatch:${dWa.id}`,
        type: 'status',
        subject: 'Hi peer',
        body: 'hi peer'
      },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_wb',
          paneKey: 'tab_wb:11111111-1111-4111-8111-111111111114'
        }
      }
    )
  ).rejects.toMatchObject({ code: 'hierarchy_routing_refused' })

  // CR-13: Rebound subordinate (no creator_dispatch_id) sending worker_done delivers to live manager
  await expect(
    activeHarness.call(
      'orchestration.send',
      {
        from: 'term_wa',
        type: 'worker_done',
        subject: 'Completed A',
        body: 'Completed task A',
        payload: JSON.stringify({ taskId: tWa.id, dispatchId: dWa.id, outcome: 'succeeded' })
      },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_wa',
          paneKey: 'tab_wa:11111111-1111-4111-8111-111111111113'
        }
      }
    )
  ).resolves.toMatchObject({ message: { to_handle: `dispatch:${dMgr.id}` } })

  // CR-17: Invalid worktree refuses before settling dWb or altering task status
  vi.spyOn(runtime, 'showTerminalWorkspaceLaunchScope').mockRejectedValueOnce(
    new Error('worktree_not_found')
  )
  await expect(
    activeHarness.call(
      'orchestration.chartSeatRebind',
      { runId: run.id, seatId: 'worker_b', worktree: 'missing_ws' },
      { runtime, caller: { kind: 'desktop' } }
    )
  ).rejects.toThrowError('worktree_not_found')
  expect(db.getDispatchContextById(dWb.id)?.status).toBe('dispatched')

  // CR-16: Terminal rebind from terminal A -> terminal B replaces old dispatch identity in snapshot Open target
  await expect(
    activeHarness.call(
      'orchestration.chartSeatRebind',
      { runId: run.id, seatId: 'worker_b', terminal: 'term_wb_replacement' },
      { runtime, caller: { kind: 'desktop' } }
    )
  ).resolves.toMatchObject({ rebound: true, mode: 'terminal' })
  const snap = buildChartRunSnapshot(runtime, db, run.id)
  const wbSnap = snap?.seats.find((s) => s.seatId === 'worker_b')
  expect(wbSnap?.openTarget).toEqual({ kind: 'terminal', handle: 'term_wb_replacement' })

  // CR-15: Promoting chainEndsHere seat that would inherit worker_b from failed manager is refused
  db.failDispatch(dMgr.id, 'Manager exited', { workerProcessExited: true })
  await expect(
    activeHarness.call(
      'orchestration.chartSeatPromote',
      { runId: run.id, seatId: 'worker_a' },
      { runtime, caller: { kind: 'desktop' } }
    )
  ).rejects.toMatchObject({ code: 'invalid_state' })
})
