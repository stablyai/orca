import { afterEach, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { OrchestrationDb } from '../db/orchestration-db'
import { startChartRun, type ChartSeatWorkerLauncher } from './chart-compiler'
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
})

function makeGatedPipelineBlueprint(): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: 'chart_pipe_gate',
    slug: 'pipe-gate',
    name: 'Gated Pipeline',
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
        gate: { enabled: true, maxRejectRounds: 1 }
      }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }
}

function makeStubRuntime(db: OrchestrationDb) {
  const stub = {
    getOrchestrationDb: () => db,
    notifyMessageArrived: vi.fn(),
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-chart-test',
      connectionId: null,
      repo: { id: 'repo_1' }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides the runtime surface read by chart gate tests.
  return stub as never as OrcaRuntimeService
}

it('preserves launchWorktreeId across new-child seats, settles supervised workers at gate escalation, and creates a new gate after retry', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const runtime = makeStubRuntime(db)
  const seenCallerWorktrees: string[] = []
  let seq = 0
  const supervisedLauncher: ChartSeatWorkerLauncher = async ({ params, chartRunLaunch }) => {
    seq += 1
    seenCallerWorktrees.push(chartRunLaunch.callerWorktreeId)
    const worktreeId = params.worktree === 'new-child' ? `wt_child_${seq}` : 'wt_root'
    const handle = `term_sup_${seq}`
    const paneKey = `tab_sup_${seq}:22222222-2222-4222-8222-22222222222${seq % 10}`
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: params.task!,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation: `runtime_test:${handle}:1`,
      worktreeId,
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(dispatch.id)
    return { state: 'ready', dispatchId: dispatch.id, assigneeHandle: handle }
  }

  const started = await startChartRun(
    { blueprint: makeGatedPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Worktree test' },
    { runtime },
    { launcher: supervisedLauncher }
  )
  expect(db.getRunBlueprint(started.runId)?.launchWorktreeId).toBe('wt_root')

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
      summary: 'Plan ok'
    },
    { launcher: supervisedLauncher }
  )

  const buildB1 = db.getSeatBinding(started.runId, 'build')!
  expect(db.getWorkerDispatch(buildB1.dispatchId!)?.worktree_id).toBe('wt_child_2')
  db.completeDispatch(buildB1.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB1.dispatchId!,
      taskId: buildB1.taskId!,
      outcome: 'succeeded',
      summary: 'Build ok'
    },
    { launcher: supervisedLauncher }
  )
  expect(seenCallerWorktrees).toEqual(['wt_root', 'wt_root', 'wt_root'])

  const reviewB1 = db.getSeatBinding(started.runId, 'review')!
  expect(db.getWorkerDispatch(reviewB1.dispatchId!)?.state).toBe('ready')
  const firstReject = await rejectPipelineStageHandoff(
    runtime,
    db,
    {
      dispatchId: reviewB1.dispatchId!,
      reason: 'Fix lint',
      isPerson: false,
      callerHandle: reviewB1.agentHandle!
    },
    { launcher: supervisedLauncher }
  )
  expect(firstReject).toMatchObject({ action: 'rejected', rejectCount: 1 })

  const buildB2 = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildB2.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB2.dispatchId!,
      taskId: buildB2.taskId!,
      outcome: 'succeeded',
      summary: 'Build fixed'
    },
    { launcher: supervisedLauncher }
  )

  const reviewB2 = db.getSeatBinding(started.runId, 'review')!
  expect(db.getWorkerDispatch(reviewB2.dispatchId!)?.state).toBe('ready')
  const esc1 = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: reviewB2.dispatchId!, reason: 'Still broken', isPerson: true },
    { launcher: supervisedLauncher }
  )
  expect(esc1.action).toBe('escalated')
  const gate1Id = esc1.action === 'escalated' ? esc1.gateId : ''
  expect(db.getGate(gate1Id)?.status).toBe('pending')
  expect(db.getWorkerDispatch(reviewB2.dispatchId!)?.state).toBe('abandoned')

  const resolved1 = db.resolveGate(gate1Id, 'Retry upstream once more')!
  await onChartDecisionGateResolved(runtime, db, resolved1, { launcher: supervisedLauncher })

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
    { launcher: supervisedLauncher }
  )

  const reviewB3 = db.getSeatBinding(started.runId, 'review')!
  const esc2 = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: reviewB3.dispatchId!, reason: 'Escalated again', isPerson: true },
    { launcher: supervisedLauncher }
  )
  expect(esc2.action).toBe('escalated')
  const gate2Id = esc2.action === 'escalated' ? esc2.gateId : ''
  expect(gate2Id).not.toBe(gate1Id)
  expect(db.getGate(gate2Id)?.status).toBe('pending')
})

it('orchestration.chartGateReject blocks session and terminal caller impersonation', async () => {
  const rpcHarness = createOrchestrationRpcHarness()
  activeHarness = rpcHarness
  const state = await rpcHarness.setup(true)
  const { db, runtime } = state
  vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockImplementation((paneKey) =>
    paneKey === rpcHarness.coordinatorPaneKey ? 'term_coord' : null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: augments real harness runtime with launch scope stub for chart tests.
  const stubRt = Object.assign(runtime, {
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-test',
      connectionId: null,
      repo: { id: 'repo_1' }
    })
  }) as unknown as OrcaRuntimeService

  let seq = 0
  const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
    seq += 1
    const dispatch = db.createDispatchContext({
      taskId: params.task!,
      assigneeHandle: `worker_gate_${seq}`,
      assigneePaneKey: `tab_g_${seq}:11111111-1111-4111-8111-11111111111${seq % 10}`,
      creator: { kind: 'system' },
      maxDepth: 10
    })
    return { state: 'ready', dispatchId: dispatch.id, assigneeHandle: dispatch.assignee_handle }
  }

  const started = await startChartRun(
    { blueprint: makeGatedPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Auth test' },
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
  const reviewB = db.getSeatBinding(started.runId, 'review')!

  const spoofSessionId = '22222222-2222-4222-8222-222222222222'
  if (!isOrcaSessionId(spoofSessionId)) {
    throw new Error('Expected valid session UUID')
  }
  await expect(
    rpcHarness.call(
      'orchestration.chartGateReject',
      { dispatch: reviewB.dispatchId!, from: reviewB.agentHandle!, reason: 'Session spoof' },
      {
        runtime,
        orchestrationCaller: {
          orcaSessionId: spoofSessionId,
          sessionId: spoofSessionId,
          workspaceId: 'wt_root',
          address: `orca_session_id:${spoofSessionId}`,
          terminalHandle: null,
          paneKey: null
        }
      }
    )
  ).rejects.toMatchObject({ code: 'forbidden' })

  await expect(
    rpcHarness.call(
      'orchestration.chartGateReject',
      { dispatch: reviewB.dispatchId!, from: reviewB.agentHandle!, reason: 'Terminal spoof' },
      {
        runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_coord',
          paneKey: rpcHarness.coordinatorPaneKey,
          launchToken: 'tok'
        }
      }
    )
  ).rejects.toMatchObject({ code: 'consumer_fenced' })

  await expect(
    rpcHarness.call(
      'orchestration.chartGateReject',
      { dispatch: reviewB.dispatchId!, from: reviewB.agentHandle!, reason: 'Valid reject' },
      { runtime }
    )
  ).resolves.toMatchObject({ action: 'rejected', edgeId: 'e_br', rejectCount: 1 })
})
