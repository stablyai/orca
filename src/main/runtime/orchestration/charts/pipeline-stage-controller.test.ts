import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { OrchestrationDb } from '../db/orchestration-db'
import { startChartRun, type ChartSeatWorkerLauncher } from './chart-compiler'
import { notifyChartRunChanged } from './chart-run-events'
import { buildChartRunSnapshot } from './chart-run-read-model'
import { subscribeChartRun } from './chart-run-subscription'
import { rejectPipelineStageHandoff } from './pipeline-gate-controller'
import { onChartDecisionGateResolved } from './pipeline-gate-resolution'
import { onWorkerDonePipelineAdvance } from './pipeline-stage-controller'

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
  vi.useRealTimers()
})

function makeLinearPipelineBlueprint(): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: 'chart_pipe_linear',
    slug: 'pipe-linear',
    name: 'Linear Pipeline',
    shape: 'pipeline',
    scope: 'profile',
    seats: [
      {
        id: 'plan',
        role: 'Planner',
        agentId: 'codex',
        brief: 'Draft plan.',
        workspaceMode: 'current',
        position: { x: 0, y: 0 }
      },
      {
        id: 'build',
        role: 'Builder',
        agentId: 'claude',
        brief: 'Implement change.',
        workspaceMode: 'new-child',
        position: { x: 220, y: 0 }
      },
      {
        id: 'review',
        role: 'Reviewer',
        agentId: 'codex',
        brief: 'Review code.',
        workspaceMode: 'current',
        chainEndsHere: true,
        position: { x: 440, y: 0 }
      },
      {
        id: 'deploy',
        role: 'Deployer',
        agentId: 'gemini',
        brief: 'Never auto-launched.',
        workspaceMode: 'current',
        position: { x: 660, y: 0 }
      }
    ],
    edges: [
      {
        id: 'e_pb',
        source: 'plan',
        target: 'build',
        kind: 'handoff',
        gate: { enabled: false, maxRejectRounds: 2 }
      },
      {
        id: 'e_br',
        source: 'build',
        target: 'review',
        kind: 'handoff',
        gate: { enabled: true, maxRejectRounds: 2 }
      },
      {
        id: 'e_rd',
        source: 'review',
        target: 'deploy',
        kind: 'handoff',
        gate: { enabled: false, maxRejectRounds: 2 }
      }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }
}

function makeFanInPipelineBlueprint(): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: 'chart_fanin',
    slug: 'fan-in',
    name: 'Fan-in Pipeline',
    shape: 'pipeline',
    scope: 'profile',
    seats: [
      {
        id: 'api',
        role: 'API Author',
        agentId: 'codex',
        brief: 'Write API.',
        workspaceMode: 'new-child',
        position: { x: 0, y: 0 }
      },
      {
        id: 'ui',
        role: 'UI Author',
        agentId: 'claude',
        brief: 'Write UI.',
        workspaceMode: 'new-child',
        position: { x: 0, y: 160 }
      },
      {
        id: 'qa',
        role: 'QA Verifier',
        agentId: 'codex',
        brief: 'Verify both.',
        workspaceMode: 'current',
        position: { x: 260, y: 80 }
      }
    ],
    edges: [
      { id: 'e_aq', source: 'api', target: 'qa', kind: 'handoff' },
      { id: 'e_uq', source: 'ui', target: 'qa', kind: 'handoff' }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }
}

function makeStubRuntime(db: OrchestrationDb, isGitRepo: boolean) {
  const notifyMessageArrived = vi.fn()
  const stub = {
    getOrchestrationDb: () => db,
    notifyMessageArrived,
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-chart-test',
      connectionId: null,
      repo: isGitRepo ? { id: 'repo_1' } : null
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides the runtime surface read by chart tests.
  const runtime = stub as never as OrcaRuntimeService & {
    notifyMessageArrived: ReturnType<typeof vi.fn>
  }
  return { runtime, notifyMessageArrived }
}

function makeStubLauncher(db: OrchestrationDb) {
  let seq = 0
  const calls: { taskId: string; from?: string }[] = []
  const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
    seq += 1
    calls.push({ taskId: params.task ?? '', from: params.from })
    const dispatch = db.createDispatchContext({
      taskId: params.task!,
      assigneeHandle: `worker_seat_${seq}`,
      assigneePaneKey: `tab_${seq}:11111111-1111-4111-8111-11111111111${seq % 10}`,
      creator: { kind: 'system' },
      maxDepth: 10
    })
    return { state: 'ready', dispatchId: dispatch.id, assigneeHandle: dispatch.assignee_handle }
  }
  return { launcher, calls }
}

it('startChartRun rejects Folder Workspaces, launches entry seats on Git workspaces, and honors AbortSignal', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const blueprint = makeLinearPipelineBlueprint()

  const folderRt = makeStubRuntime(db, false)
  const folderStub = makeStubLauncher(db)
  await expect(
    startChartRun(
      { blueprint, worktree: 'id:wt_root', objective: 'Test folder' },
      { runtime: folderRt.runtime },
      { launcher: folderStub.launcher }
    )
  ).rejects.toMatchObject({ code: 'folder_workspace_worktree_unsupported' })
  expect(folderStub.calls).toHaveLength(0)

  const gitRt = makeStubRuntime(db, true)
  const abortedController = new AbortController()
  abortedController.abort()
  await expect(
    startChartRun(
      { blueprint, worktree: 'id:wt_root' },
      { runtime: gitRt.runtime, signal: abortedController.signal },
      { launcher: folderStub.launcher }
    )
  ).rejects.toMatchObject({ code: 'request_aborted' })

  const gitStub = makeStubLauncher(db)
  const started = await startChartRun(
    { blueprint, worktree: 'id:wt_root', objective: 'Ship pipeline' },
    { runtime: gitRt.runtime },
    { launcher: gitStub.launcher }
  )
  expect(gitStub.calls).toHaveLength(1)
  expect(started.seats.find((s) => s.seatId === 'plan')?.status).toBe('ready')
  expect(started.seats.find((s) => s.seatId === 'build')?.status).toBe('waiting')
  const buildTask = db.getTask(started.seats.find((s) => s.seatId === 'build')!.taskId!)
  expect(buildTask?.status).toBe('pending')
  expect(JSON.parse(buildTask!.deps!)).toEqual([
    started.seats.find((s) => s.seatId === 'plan')!.taskId!
  ])
})

it('onWorkerDonePipelineAdvance forwards upstream summaries, deduplicates dispatchId, waits for fan-in, and stops at chainEndsHere', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const { runtime } = makeStubRuntime(db, true)
  const { launcher, calls } = makeStubLauncher(db)

  const linear = await startChartRun(
    { blueprint: makeLinearPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Linear' },
    { runtime },
    { launcher }
  )
  const planBinding = db.getSeatBinding(linear.runId, 'plan')!
  db.completeDispatch(planBinding.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: linear.runId,
      dispatchId: planBinding.dispatchId!,
      taskId: planBinding.taskId!,
      outcome: 'succeeded',
      summary: 'Plan finalized: use SQLite.'
    },
    { launcher }
  )
  expect(calls).toHaveLength(2)
  const buildBinding = db.getSeatBinding(linear.runId, 'build')!
  expect(db.getTask(buildBinding.taskId!)?.spec).toContain('Plan finalized: use SQLite.')

  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: linear.runId,
      dispatchId: planBinding.dispatchId!,
      taskId: planBinding.taskId!,
      outcome: 'succeeded',
      summary: 'Duplicate callback'
    },
    { launcher }
  )
  expect(calls).toHaveLength(2)

  db.completeDispatch(buildBinding.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: linear.runId,
      dispatchId: buildBinding.dispatchId!,
      taskId: buildBinding.taskId!,
      outcome: 'succeeded',
      summary: 'Built patch'
    },
    { launcher }
  )
  expect(calls).toHaveLength(3)
  const reviewBinding = db.getSeatBinding(linear.runId, 'review')!
  db.completeDispatch(reviewBinding.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: linear.runId,
      dispatchId: reviewBinding.dispatchId!,
      taskId: reviewBinding.taskId!,
      outcome: 'succeeded',
      summary: 'Approved'
    },
    { launcher }
  )
  expect(calls).toHaveLength(3)
  expect(db.getSeatBinding(linear.runId, 'deploy')?.status).toBe('waiting')

  const fanRt = makeStubRuntime(db, true)
  const fanStub = makeStubLauncher(db)
  const fan = await startChartRun(
    { blueprint: makeFanInPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Fan in' },
    { runtime: fanRt.runtime },
    { launcher: fanStub.launcher }
  )
  expect(fanStub.calls).toHaveLength(2)
  const apiBinding = db.getSeatBinding(fan.runId, 'api')!
  const uiBinding = db.getSeatBinding(fan.runId, 'ui')!
  db.completeDispatch(apiBinding.dispatchId!)
  db.db
    .prepare('UPDATE tasks SET status = ?, result = ? WHERE id = ?')
    .run('completed', 'API ready', apiBinding.taskId!)
  await onWorkerDonePipelineAdvance(
    fanRt.runtime,
    db,
    {
      runId: fan.runId,
      dispatchId: apiBinding.dispatchId!,
      taskId: apiBinding.taskId!,
      outcome: 'succeeded',
      summary: 'API ready'
    },
    { launcher: fanStub.launcher }
  )
  expect(fanStub.calls).toHaveLength(2)
  expect(db.getSeatBinding(fan.runId, 'qa')?.status).toBe('waiting')

  db.completeDispatch(uiBinding.dispatchId!)
  db.db
    .prepare('UPDATE tasks SET status = ?, result = ? WHERE id = ?')
    .run('completed', 'UI ready', uiBinding.taskId!)
  await onWorkerDonePipelineAdvance(
    fanRt.runtime,
    db,
    {
      runId: fan.runId,
      dispatchId: uiBinding.dispatchId!,
      taskId: uiBinding.taskId!,
      outcome: 'succeeded',
      summary: 'UI ready'
    },
    { launcher: fanStub.launcher }
  )
  expect(fanStub.calls).toHaveLength(3)
  const qaSpec = db.getTask(db.getSeatBinding(fan.runId, 'qa')!.taskId!)?.spec ?? ''
  expect(qaSpec).toContain('API ready')
  expect(qaSpec).toContain('UI ready')
})

it('rejectPipelineStageHandoff checks caller auth, handles retries/idempotency, and escalates to a decision gate', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const { runtime } = makeStubRuntime(db, true)
  const { launcher } = makeStubLauncher(db)

  const started = await startChartRun(
    { blueprint: makeLinearPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Reject test' },
    { runtime },
    { launcher }
  )
  const planB = db.getSeatBinding(started.runId, 'plan')!
  db.completeDispatch(planB.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: planB.dispatchId!,
      taskId: planB.taskId!,
      outcome: 'succeeded',
      summary: 'Plan done'
    },
    { launcher }
  )
  const buildB1 = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildB1.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB1.dispatchId!,
      taskId: buildB1.taskId!,
      outcome: 'succeeded',
      summary: 'Build v1'
    },
    { launcher }
  )

  const reviewB1 = db.getSeatBinding(started.runId, 'review')!
  await expect(
    rejectPipelineStageHandoff(
      runtime,
      db,
      {
        dispatchId: reviewB1.dispatchId!,
        reason: 'Unauthorized',
        isPerson: false,
        callerHandle: 'intruder'
      },
      { launcher }
    )
  ).rejects.toMatchObject({ code: 'forbidden' })

  const r1 = await rejectPipelineStageHandoff(
    runtime,
    db,
    {
      dispatchId: reviewB1.dispatchId!,
      reason: 'Missing error test',
      isPerson: false,
      callerHandle: reviewB1.agentHandle!
    },
    { launcher }
  )
  expect(r1).toMatchObject({
    action: 'rejected',
    edgeId: 'e_br',
    rejectCount: 1,
    maxRejectRounds: 2
  })
  const dupR1 = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: reviewB1.dispatchId!, reason: 'Duplicate retry', isPerson: true },
    { launcher }
  )
  expect(dupR1).toMatchObject({ action: 'rejected', rejectCount: 1 })

  const buildB2 = db.getSeatBinding(started.runId, 'build')!
  expect(buildB2.dispatchId).not.toBe(buildB1.dispatchId)
  expect(db.getTask(buildB2.taskId!)?.spec).toContain('Missing error test')
  db.completeDispatch(buildB2.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB2.dispatchId!,
      taskId: buildB2.taskId!,
      outcome: 'succeeded',
      summary: 'Build v2'
    },
    { launcher }
  )

  const reviewB2 = db.getSeatBinding(started.runId, 'review')!
  const r2 = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: reviewB2.dispatchId!, reason: 'Still flaky', isPerson: true },
    { launcher }
  )
  expect(r2).toMatchObject({ action: 'rejected', rejectCount: 2, maxRejectRounds: 2 })

  const buildB3 = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildB3.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB3.dispatchId!,
      taskId: buildB3.taskId!,
      outcome: 'succeeded',
      summary: 'Build v3'
    },
    { launcher }
  )

  const reviewB3 = db.getSeatBinding(started.runId, 'review')!
  const escalated = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: reviewB3.dispatchId!, reason: 'Needs human judgment', isPerson: true },
    { launcher }
  )
  expect(escalated).toMatchObject({
    action: 'escalated',
    edgeId: 'e_br',
    rejectCount: 2,
    maxRejectRounds: 2
  })
  const gateId = escalated.action === 'escalated' ? escalated.gateId : ''
  expect(db.getGate(gateId)?.status).toBe('pending')
  expect(db.getSeatBinding(started.runId, 'review')?.status).toBe('needs_you')
})

it('onChartDecisionGateResolved handles Accept and continue, Retry upstream once more, and Stop pipeline including orchestration.gateResolve', async () => {
  const rpcHarness = createOrchestrationRpcHarness()
  activeHarness = rpcHarness
  const state = await rpcHarness.setup(false)
  const { db, runtime } = state
  const { launcher } = makeStubLauncher(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: augments real harness runtime with launch scope stub for chart tests.
  const stubRt = Object.assign(runtime, {
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-test',
      connectionId: null,
      repo: { id: 'repo_1' }
    })
  }) as unknown as OrcaRuntimeService

  const started = await startChartRun(
    { blueprint: makeLinearPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Gate resolve' },
    { runtime: stubRt },
    { launcher }
  )
  const planB = db.getSeatBinding(started.runId, 'plan')!
  db.completeDispatch(planB.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: planB.dispatchId!,
      taskId: planB.taskId!,
      outcome: 'succeeded',
      summary: 'P'
    },
    { launcher }
  )
  const buildB = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildB.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: buildB.dispatchId!,
      taskId: buildB.taskId!,
      outcome: 'succeeded',
      summary: 'B'
    },
    { launcher }
  )

  const reviewB1 = db.getSeatBinding(started.runId, 'review')!
  await rejectPipelineStageHandoff(
    stubRt,
    db,
    { dispatchId: reviewB1.dispatchId!, reason: 'R1', isPerson: true },
    { launcher }
  )
  const b2 = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(b2.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: b2.dispatchId!,
      taskId: b2.taskId!,
      outcome: 'succeeded',
      summary: 'B2'
    },
    { launcher }
  )
  const reviewB2 = db.getSeatBinding(started.runId, 'review')!
  await rejectPipelineStageHandoff(
    stubRt,
    db,
    { dispatchId: reviewB2.dispatchId!, reason: 'R2', isPerson: true },
    { launcher }
  )
  const b3 = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(b3.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: b3.dispatchId!,
      taskId: b3.taskId!,
      outcome: 'succeeded',
      summary: 'B3'
    },
    { launcher }
  )
  const reviewB3 = db.getSeatBinding(started.runId, 'review')!
  const esc = await rejectPipelineStageHandoff(
    stubRt,
    db,
    { dispatchId: reviewB3.dispatchId!, reason: 'Escalate', isPerson: true },
    { launcher }
  )
  const gateId = esc.action === 'escalated' ? esc.gateId : ''

  const resolvedAccept = db.resolveGate(gateId, 'Accept and continue')!
  await onChartDecisionGateResolved(stubRt, db, resolvedAccept, { launcher })
  const reviewAfterAccept = db.getSeatBinding(started.runId, 'review')!
  expect(reviewAfterAccept.status).toBe('running')
  expect(reviewAfterAccept.dispatchId).not.toBe(reviewB3.dispatchId)
  expect(db.getTask(reviewAfterAccept.taskId!)?.spec).toContain('Accept and continue')

  const gateRetry = db.createGate({
    taskId: reviewAfterAccept.taskId!,
    question: 'Retry?',
    options: ['Accept and continue', 'Retry upstream once more', 'Stop pipeline']
  })
  db.db
    .prepare('UPDATE orchestration_pipeline_stage_state SET gate_id = ? WHERE gate_id = ?')
    .run(gateRetry.id, gateId)
  const resolvedRetry = db.resolveGate(gateRetry.id, 'Retry upstream once more')!
  await onChartDecisionGateResolved(stubRt, db, resolvedRetry, { launcher })
  expect(db.getSeatBinding(started.runId, 'build')?.dispatchId).not.toBe(b3.dispatchId)
  expect(db.getTask(db.getSeatBinding(started.runId, 'build')!.taskId!)?.spec).toContain(
    'Retry upstream once more'
  )

  const gateStop = db.createGate({
    taskId: reviewAfterAccept.taskId!,
    question: 'Stop?',
    options: ['Accept and continue', 'Retry upstream once more', 'Stop pipeline']
  })
  db.db
    .prepare('UPDATE orchestration_pipeline_stage_state SET gate_id = ? WHERE gate_id = ?')
    .run(gateStop.id, gateRetry.id)
  await rpcHarness.call(
    'orchestration.gateResolve',
    { id: gateStop.id, resolution: 'Stop pipeline' },
    { runtime, caller: { kind: 'desktop' } }
  )
  await Promise.resolve()
  expect(db.getSeatBinding(started.runId, 'review')?.status).toBe('vacant')
  expect(db.getTask(reviewAfterAccept.taskId!)?.status).toBe('failed')
})

it('orchestration.chartSeatPromote rewires failed manager edges and buildChartRunSnapshot + subscribeChartRun reflect orphaned/quarantined state', async () => {
  const rpcHarness = createOrchestrationRpcHarness()
  activeHarness = rpcHarness
  const state = await rpcHarness.setup(false)
  vi.useFakeTimers()
  const { db, runtime } = state
  const blueprint: OrchestrationChartBlueprint = {
    schemaVersion: 1,
    id: 'chart_h_live',
    slug: 'hier-live',
    name: 'Hierarchy Live',
    shape: 'hierarchy',
    scope: 'profile',
    seats: [
      {
        id: 'dir',
        role: 'Director',
        agentId: 'codex',
        brief: 'Top',
        workspaceMode: 'current',
        position: { x: 100, y: 0 }
      },
      {
        id: 'mgr',
        role: 'Manager',
        agentId: 'claude',
        brief: 'Mid',
        workspaceMode: 'new-child',
        position: { x: 100, y: 120 }
      },
      {
        id: 'worker',
        role: 'Worker',
        agentId: 'codex',
        brief: 'Leaf',
        workspaceMode: 'new-child',
        position: { x: 100, y: 240 }
      }
    ],
    edges: [
      { id: 'e_dm', source: 'dir', target: 'mgr', kind: 'manages' },
      { id: 'e_mw', source: 'mgr', target: 'worker', kind: 'manages' }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }
  const run = db.createRun({
    objective: 'Org chart',
    coordinatorHandle: 'chart_coord_hier-live',
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({ runId: run.id, chartId: blueprint.id, blueprint })
  const tDir = db.createTask({ runId: run.id, spec: 'Dir' })
  const tMgr = db.createTask({ runId: run.id, parentId: tDir.id, spec: 'Mgr' })
  const tW = db.createTask({ runId: run.id, parentId: tMgr.id, spec: 'Worker' })
  const dDir = db.createDispatchContext({
    taskId: tDir.id,
    assigneeHandle: 'dir_1',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  const dMgr = db.createDispatchContext({
    taskId: tMgr.id,
    assigneeHandle: 'mgr_1',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  const dW = db.createDispatchContext({
    taskId: tW.id,
    assigneeHandle: 'wrk_1',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'dir',
    taskId: tDir.id,
    dispatchId: dDir.id,
    agentHandle: 'dir_1',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'mgr',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'mgr_1',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'worker',
    taskId: tW.id,
    dispatchId: dW.id,
    agentHandle: 'wrk_1',
    status: 'running'
  })

  const frames: { type: string; revision?: number }[] = []
  const unsubscribe = subscribeChartRun(runtime, run.id, (frame) => {
    frames.push(
      frame.type === 'snapshot'
        ? { type: frame.type, revision: frame.snapshot.revision }
        : { type: frame.type }
    )
  })
  expect(frames.map((f) => f.type)).toEqual(['begin', 'snapshot'])

  await expect(
    rpcHarness.call(
      'orchestration.chartSeatPromote',
      { runId: run.id, seatId: 'worker' },
      { runtime, caller: { kind: 'desktop' } }
    )
  ).rejects.toMatchObject({ code: 'invalid_state' })

  db.completeDispatch(dMgr.id)
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'mgr',
    taskId: tMgr.id,
    dispatchId: dMgr.id,
    agentHandle: 'mgr_1',
    status: 'failed'
  })
  const orphanSnap = buildChartRunSnapshot(runtime, db, run.id)!
  expect(orphanSnap.seats.find((s) => s.seatId === 'worker')?.orphanedBranch).toBe(true)
  expect(orphanSnap.edges.find((e) => e.edgeId === 'e_mw')?.quarantined).toBe(true)

  const promoted = await rpcHarness.call(
    'orchestration.chartSeatPromote',
    { runId: run.id, seatId: 'worker' },
    { runtime, caller: { kind: 'desktop' } }
  )
  expect(promoted).toMatchObject({
    promoted: true,
    blueprint: {
      edges: [{ id: 'e_dm', source: 'dir', target: 'worker', kind: 'manages' }]
    }
  })
  expect(db.getSeatBinding(run.id, 'mgr')?.status).toBe('vacant')

  await vi.advanceTimersByTimeAsync(100)
  expect(frames.some((f) => f.type === 'snapshot' && f.revision === 2)).toBe(true)
  const countBeforeUnsub = frames.length
  unsubscribe()
  db.upsertSeatBinding({
    runId: run.id,
    seatId: 'dir',
    taskId: tDir.id,
    dispatchId: dDir.id,
    agentHandle: 'dir_1',
    status: 'done'
  })
  notifyChartRunChanged(db, run.id)
  await vi.advanceTimersByTimeAsync(100)
  expect(frames).toHaveLength(countBeforeUnsub)
})

it('validates seatBriefOverrides with own-property lookups before creating a Run', async () => {
  vi.useRealTimers()
  activeHarness = createOrchestrationRpcHarness()
  const { runtime } = activeHarness.setup(false)
  const db = runtime.getOrchestrationDb()
  vi.spyOn(runtime, 'showTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: 'ws_override',
    path: '/tmp/ws_override',
    connectionId: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only repo fields read by chart compiler.
    repo: { id: 'repo_1', name: 'orca', path: '/tmp/ws_override' } as never,
    folderWorkspace: null
  })

  const bp = makeLinearPipelineBlueprint()
  const constructorSeatBp: OrchestrationChartBlueprint = {
    ...bp,
    seats: [{ ...bp.seats[0]!, id: 'constructor', brief: 'Saved constructor brief.' }],
    edges: []
  }
  await expect(
    startChartRun(
      {
        blueprint: constructorSeatBp,
        worktree: 'ws_override',
        seatBriefOverrides: { constructor: 'x'.repeat(8001) }
      },
      { runtime }
    )
  ).rejects.toMatchObject({ code: 'invalid_chart' })
  expect(db.listChartBackedRuns()).toEqual([])

  const started = await startChartRun(
    {
      blueprint: constructorSeatBp,
      worktree: 'ws_override',
      seatBriefOverrides: {}
    },
    { runtime },
    {
      launcher: async () => ({ dispatchId: 'disp_ctor', state: 'ready' })
    }
  )
  expect(started.blueprint.seats[0]?.brief).toBe('Saved constructor brief.')
})
