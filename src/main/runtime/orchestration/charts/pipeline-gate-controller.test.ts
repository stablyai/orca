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
import { openRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../db/remote-owned/remote-placements'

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

it('CR-19/CR-22/CR-23/CR-24: keeps task blocked with another pending gate, recovers failed relaunch without burning rounds, and prevents round overflow on replay', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const runtime = makeStubRuntime(db)
  let seq = 0
  let failNextLaunch = false
  const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
    seq += 1
    if (failNextLaunch) {
      failNextLaunch = false
      return { state: 'failed', lastError: 'transient launch error' }
    }
    const dispatch = db.createDispatchContext({
      taskId: params.task!,
      assigneeHandle: `worker_${seq}`,
      assigneePaneKey: `tab_${seq}:11111111-1111-4111-8111-11111111111${seq % 10}`,
      creator: { kind: 'system' },
      maxDepth: 10
    })
    return { state: 'ready', dispatchId: dispatch.id, assigneeHandle: dispatch.assignee_handle }
  }

  const started = await startChartRun(
    {
      blueprint: makeGatedPipelineBlueprint(),
      worktree: 'id:wt_root',
      objective: 'Gate durability'
    },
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
      summary: 'P'
    },
    { launcher }
  )
  const buildB = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildB.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildB.dispatchId!,
      taskId: buildB.taskId!,
      outcome: 'succeeded',
      summary: 'B1'
    },
    { launcher }
  )
  const review1 = db.getSeatBinding(started.runId, 'review')!

  // Round 1 fails upstream relaunch -> recorded cleanly as launchFailed, retry recovers same dispatch without burning a round
  failNextLaunch = true
  const firstFail = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: review1.dispatchId!, reason: 'Need tests', isPerson: true },
    { launcher }
  )
  expect(firstFail).toMatchObject({
    action: 'rejected',
    rejectCount: 1,
    launchFailed: true,
    launchError: 'transient launch error'
  })
  expect(db.getPipelineStageTransition(started.runId, 'e_br', review1.dispatchId!)).toMatchObject({
    decision: 'rejected',
    rejectCount: 1,
    launchStatus: 'failed'
  })

  const recovered = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: review1.dispatchId!, reason: 'Need tests', isPerson: true },
    { launcher }
  )
  expect(recovered).toMatchObject({ action: 'rejected', rejectCount: 1 })
  expect(recovered.action === 'rejected' && recovered.launchFailed).toBeFalsy()
  expect(db.getPipelineEdgeRejectCount(started.runId, 'e_br')).toBe(1)

  // Replay after recovery must not consume round 2 or escalate
  const replayOk = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: review1.dispatchId!, reason: 'Need tests', isPerson: true },
    { launcher }
  )
  expect(replayOk).toMatchObject({ action: 'rejected', rejectCount: 1 })

  // Finish retried build, open an independent pending gate on review, then exhaust rounds -> escalate
  const buildRetry = db.getSeatBinding(started.runId, 'build')!
  db.completeDispatch(buildRetry.dispatchId!)
  await onWorkerDonePipelineAdvance(
    runtime,
    db,
    {
      runId: started.runId,
      dispatchId: buildRetry.dispatchId!,
      taskId: buildRetry.taskId!,
      outcome: 'succeeded',
      summary: 'B2'
    },
    { launcher }
  )
  const review2 = db.getSeatBinding(started.runId, 'review')!

  const esc = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: review2.dispatchId!, reason: 'Still broken', isPerson: true },
    { launcher }
  )
  expect(esc.action).toBe('escalated')
  if (esc.action !== 'escalated') {
    return
  }

  // Create a sibling pending gate after escalation; Accept and continue must stay deferred until both resolve.
  const siblingGate = db.createGate({ taskId: review2.taskId!, question: 'Security signoff?' })

  // Resolve chart escalation while siblingGate is still pending -> must defer downstream relaunch
  const countBeforeAccept = seq
  const resolvedEsc = db.resolveGateWithClaim(esc.gateId, 'Accept and continue')
  expect(resolvedEsc.claimed).toBe(true)
  await onChartDecisionGateResolved(runtime, db, resolvedEsc.gate!, { launcher })
  expect(seq).toBe(countBeforeAccept)
  expect(db.getTask(review2.taskId!)?.status).toBe('blocked')
  expect(db.getPipelineStageTransition(started.runId, 'e_br', review2.dispatchId!)).toMatchObject({
    deferredAction: 'accept',
    launchStatus: 'pending'
  })

  // Resolving the final gate unblocks & launches downstream once
  const resolvedSibling = db.resolveGateWithClaim(siblingGate.id, 'Approved')
  await onChartDecisionGateResolved(runtime, db, resolvedSibling.gate!, { launcher })
  expect(seq).toBe(countBeforeAccept + 1)
  expect(db.getSeatBinding(started.runId, 'review')?.status).toBe('running')
  expect(db.getPipelineStageTransition(started.runId, 'e_br', review2.dispatchId!)).toMatchObject({
    deferredAction: null,
    launchStatus: 'launched'
  })
})

it('CR-20/CR-21/CR-25: rejects invalid chart gate answers before claiming, stops sibling dispatched work, and refuses late rejections', async () => {
  activeHarness = createOrchestrationRpcHarness()
  const harness = activeHarness
  const { db, runtime } = harness.setup(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: augments real harness runtime with launch scope stub.
  const stubRt = Object.assign(runtime, {
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-stop-test',
      connectionId: null,
      repo: { id: 'repo_1' }
    })
  }) as unknown as OrcaRuntimeService

  const branchBlueprint: OrchestrationChartBlueprint = {
    schemaVersion: 1,
    id: 'chart_branch_stop',
    slug: 'branch-stop',
    name: 'Branch Stop Pipeline',
    shape: 'pipeline',
    scope: 'profile',
    seats: [
      {
        id: 'a',
        role: 'Lead',
        agentId: 'claude',
        brief: 'Start',
        workspaceMode: 'current',
        position: { x: 0, y: 0 }
      },
      {
        id: 'b',
        role: 'Branch B',
        agentId: 'claude',
        brief: 'Review',
        workspaceMode: 'current',
        position: { x: 200, y: 0 }
      },
      {
        id: 'c',
        role: 'Sibling C',
        agentId: 'claude',
        brief: 'Parallel',
        workspaceMode: 'current',
        position: { x: 200, y: 120 }
      },
      {
        id: 'd',
        role: 'Final D',
        agentId: 'claude',
        brief: 'End',
        workspaceMode: 'current',
        position: { x: 400, y: 120 }
      }
    ],
    edges: [
      {
        id: 'e_ab',
        source: 'a',
        target: 'b',
        kind: 'handoff',
        gate: { enabled: true, maxRejectRounds: 1 }
      },
      {
        id: 'e_ac',
        source: 'a',
        target: 'c',
        kind: 'handoff',
        gate: { enabled: false, maxRejectRounds: 1 }
      },
      {
        id: 'e_cd',
        source: 'c',
        target: 'd',
        kind: 'handoff',
        gate: { enabled: false, maxRejectRounds: 1 }
      }
    ],
    updatedAt: '2026-12-08T12:00:00.000Z'
  }

  let seq = 0
  const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
    seq += 1
    const dispatch = db.createDispatchContext({
      taskId: params.task!,
      assigneeHandle: `worker_s_${seq}`,
      assigneePaneKey: `tab_s_${seq}:11111111-1111-4111-8111-11111111111${seq % 10}`,
      creator: { kind: 'system' },
      maxDepth: 10
    })
    return { state: 'ready', dispatchId: dispatch.id, assigneeHandle: dispatch.assignee_handle }
  }

  const started = await startChartRun(
    { blueprint: branchBlueprint, worktree: 'id:wt_root', objective: 'Stop sibling' },
    { runtime: stubRt },
    { launcher }
  )
  const seatA = db.getSeatBinding(started.runId, 'a')!
  db.completeDispatch(seatA.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: seatA.dispatchId!,
      taskId: seatA.taskId!,
      outcome: 'succeeded',
      summary: 'A done'
    },
    { launcher }
  )

  const seatB = db.getSeatBinding(started.runId, 'b')!
  const seatC = db.getSeatBinding(started.runId, 'c')!
  await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: seatB.dispatchId!, reason: 'R1', isPerson: true },
    { launcher }
  )
  const seatARetry = db.getSeatBinding(started.runId, 'a')!
  db.completeDispatch(seatARetry.dispatchId!)
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: seatARetry.dispatchId!,
      taskId: seatARetry.taskId!,
      outcome: 'succeeded',
      summary: 'A2'
    },
    { launcher }
  )
  const seatB2 = db.getSeatBinding(started.runId, 'b')!
  const esc = await rejectPipelineStageHandoff(
    runtime,
    db,
    { dispatchId: seatB2.dispatchId!, reason: 'R2', isPerson: true },
    { launcher }
  )
  expect(esc.action).toBe('escalated')
  if (esc.action !== 'escalated') {
    return
  }

  // Invalid resolution must fail before claiming the gate
  await expect(
    harness.call(
      'orchestration.gateResolve',
      { id: esc.gateId, resolution: 'Typo choice' },
      { runtime, caller: { kind: 'desktop' } }
    )
  ).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(db.getGate(esc.gateId)?.status).toBe('pending')

  // Valid Stop pipeline resolves gate, marks run stopped, fails dispatched sibling C, and blocks D launch
  await harness.call(
    'orchestration.gateResolve',
    { id: esc.gateId, resolution: 'Stop pipeline' },
    { runtime, caller: { kind: 'desktop' } }
  )
  await vi.waitFor(() => {
    expect(db.getRunBlueprint(started.runId)?.stoppedAt).toBeTruthy()
  })
  expect(db.getTask(seatC.taskId!)?.status).toBe('failed')

  // Replaying resolved gate returns claimed: false without touching downstream or re-running effects
  expect(db.resolveGateWithClaim(esc.gateId, 'Stop pipeline').claimed).toBe(false)

  // Late worker_done on sibling C must NOT launch D after Stop pipeline
  const countAfterStop = seq
  await onWorkerDonePipelineAdvance(
    stubRt,
    db,
    {
      runId: started.runId,
      dispatchId: seatC.dispatchId!,
      taskId: seatC.taskId!,
      outcome: 'succeeded',
      summary: 'Late C'
    },
    { launcher }
  )
  expect(seq).toBe(countAfterStop)
  expect(db.getSeatBinding(started.runId, 'd')?.status).toBe('vacant')
})

it('CR-27: refuses gate rejection before mutating local dispatch when a paired server holds an active remote worker', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  const runtime = makeStubRuntime(db)
  const link = {
    environmentId: 'env_remote',
    name: 'Paired Box',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  }
  let remoteLink: ReturnType<typeof openRemoteRunLink> | undefined
  let seq = 0
  const launcher: ChartSeatWorkerLauncher = async ({ params, chartRunLaunch }) => {
    seq += 1
    if (seq === 1) {
      // Upstream local plan finishes quickly; next build starts remotely and keeps an active remote hold.
      const d = db.createDispatchContext({
        taskId: params.task!,
        assigneeHandle: 'local_plan',
        creator: { kind: 'system' },
        maxDepth: 10
      })
      return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
    }
    remoteLink ??= openRemoteRunLink(db, chartRunLaunch.run.id, link)
    reserveRemotePlacement(db, {
      link: remoteLink,
      taskId: params.task!,
      requestKey: `req_hold_${seq}`,
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: remoteLink.conversation_id,
      taskId: params.task!,
      dispatchId: `rem_hold_${seq}`,
      requestKey: `req_hold_${seq}`,
      agent: 'claude'
    })
    return { state: 'ready', dispatchId: `rem_hold_${seq}` }
  }

  const started = await startChartRun(
    { blueprint: makeGatedPipelineBlueprint(), worktree: 'id:wt_root', objective: 'Remote hold' },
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
      summary: 'P'
    },
    { launcher }
  )
  const buildB = db.getSeatBinding(started.runId, 'build')!
  // Mark build finished locally via remote state while keeping another active remote hold on review:
  // Simpler: test upstream remote hold directly while downstream review holds an active local dispatch.
  const reviewB = db.getSeatBinding(started.runId, 'review')!
  db.updateTaskStatus(reviewB.taskId!, 'ready')
  const localReviewDispatch = db.createDispatchContext({
    taskId: reviewB.taskId!,
    assigneeHandle: 'local_review',
    creator: { kind: 'system' },
    maxDepth: 10
  })
  db.upsertSeatBinding({
    runId: started.runId,
    seatId: 'review',
    taskId: reviewB.taskId,
    dispatchId: localReviewDispatch.id,
    status: 'running'
  })

  await expect(
    rejectPipelineStageHandoff(runtime, db, {
      dispatchId: localReviewDispatch.id,
      reason: 'Hold active on upstream build',
      isPerson: true
    })
  ).rejects.toMatchObject({ code: 'task_not_startable' })
  expect(db.getDispatchContextById(localReviewDispatch.id)?.status).toBe('dispatched')
  expect(buildB.taskId).toBeTruthy()
})
