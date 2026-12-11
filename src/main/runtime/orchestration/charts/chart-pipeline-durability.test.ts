import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import { importRemoteOwnedItem } from '../db/remote-owned/remote-owned-import'
import { openRemoteRunLink, remoteServerPin } from '../db/remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../db/remote-owned/remote-placements'
import type { ChartRunStreamFrame } from '../../../../shared/orchestration/charts/chart-live-types'
import { subscribeChartRun } from './chart-run-subscription'
import {
  launchSeatWorker,
  seatTargetWorktree,
  startChartRun,
  type ChartSeatWorkerLauncher
} from './chart-compiler'
import { recoverPendingPipelineAdvances } from './pipeline-advance-recovery'
import { notifySettledRemoteWorker, onWorkerDonePipelineAdvance } from './pipeline-stage-controller'

const openDbs: OrchestrationDb[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
})

function makeStubRuntime(db: OrchestrationDb) {
  const stub = {
    getOrchestrationDb: () => db,
    notifyMessageArrived: vi.fn(),
    showTerminalWorkspaceLaunchScope: async () => ({
      id: 'wt_root',
      path: '/tmp/orca-durability-test',
      connectionId: null,
      repo: { id: 'repo_1' }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the runtime surface read by chart pipeline durability tests.
  return stub as never as OrcaRuntimeService
}

describe('chart pipeline durability, remote validation & recovery', () => {
  it('CR-26: blocks fan-in join if any incoming branch has chainEndsHere regardless of completion order', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_fanin_end',
      slug: 'fanin-end',
      name: 'Fan-In Termination',
      shape: 'pipeline',
      scope: 'profile',
      seats: [
        {
          id: 'a',
          role: 'Branch A',
          agentId: 'claude',
          brief: 'A',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        },
        {
          id: 'b',
          role: 'Branch B (ends)',
          agentId: 'claude',
          brief: 'B',
          workspaceMode: 'current',
          chainEndsHere: true,
          position: { x: 0, y: 120 }
        },
        {
          id: 'c',
          role: 'Merge C',
          agentId: 'claude',
          brief: 'C',
          workspaceMode: 'current',
          position: { x: 240, y: 60 }
        }
      ],
      edges: [
        { id: 'e_ac', source: 'a', target: 'c', kind: 'handoff' },
        { id: 'e_bc', source: 'b', target: 'c', kind: 'handoff' }
      ],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }

    let launches = 0
    const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
      launches += 1
      const d = db.createDispatchContext({
        taskId: params.task!,
        assigneeHandle: `w_${launches}`,
        creator: { kind: 'system' },
        maxDepth: 10
      })
      return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
    }

    const started = await startChartRun(
      { blueprint, worktree: 'id:wt_root', objective: 'Fan-in termination' },
      { runtime },
      { launcher }
    )
    const seatB = db.getSeatBinding(started.runId, 'b')!
    const seatA = db.getSeatBinding(started.runId, 'a')!

    // B (chainEndsHere: true) completes first, then A (chainEndsHere: false) completes second
    db.completeDispatch(seatB.dispatchId!)
    await onWorkerDonePipelineAdvance(
      runtime,
      db,
      {
        runId: started.runId,
        dispatchId: seatB.dispatchId!,
        taskId: seatB.taskId!,
        outcome: 'succeeded',
        summary: 'B ok'
      },
      { launcher }
    )
    db.completeDispatch(seatA.dispatchId!)
    await onWorkerDonePipelineAdvance(
      runtime,
      db,
      {
        runId: started.runId,
        dispatchId: seatA.dispatchId!,
        taskId: seatA.taskId!,
        outcome: 'succeeded',
        summary: 'A ok'
      },
      { launcher }
    )

    expect(launches).toBe(2)
    expect(db.getSeatBinding(started.runId, 'c')?.status).toBe('waiting')
  })

  it('CR-28: drives remote pipeline advance only when imported worker_state confirms completed (never on failed)', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_remote_outcome',
      slug: 'remote-outcome',
      name: 'Remote Outcome',
      shape: 'pipeline',
      scope: 'profile',
      seats: [
        {
          id: 'upstream',
          role: 'Upstream',
          agentId: 'claude',
          brief: 'U',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        },
        {
          id: 'downstream',
          role: 'Downstream',
          agentId: 'claude',
          brief: 'D',
          workspaceMode: 'current',
          position: { x: 240, y: 0 }
        }
      ],
      edges: [{ id: 'e_ud', source: 'upstream', target: 'downstream', kind: 'handoff' }],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }

    const serverConfig: OrchestrationWorkerServer = {
      environmentId: 'env_r',
      name: 'Paired Box',
      peerFingerprint: 'fp_r_srv',
      homePeerFingerprint: 'fp_r_home',
      pairingRevision: 1
    }
    const server = remoteServerPin(serverConfig)
    let link: ReturnType<typeof openRemoteRunLink> | undefined
    let launches = 0
    const launcher: ChartSeatWorkerLauncher = async ({ params, chartRunLaunch }) => {
      launches += 1
      if (launches === 1) {
        link = openRemoteRunLink(db, chartRunLaunch.run.id, serverConfig)
        reserveRemotePlacement(db, {
          link,
          taskId: params.task!,
          requestKey: 'req_rem_out',
          creator: { kind: 'system' }
        })
        recordRemoteStart(db, {
          conversationId: link.conversation_id,
          taskId: params.task!,
          dispatchId: 'rem_disp_1',
          requestKey: 'req_rem_out',
          peerRunId: 'peer_1',
          agent: 'claude'
        })
        return { state: 'ready', dispatchId: 'rem_disp_1' }
      }
      const d = db.createDispatchContext({
        taskId: params.task!,
        assigneeHandle: `w_${launches}`,
        creator: { kind: 'system' },
        maxDepth: 10
      })
      return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
    }

    const started = await startChartRun(
      { blueprint, worktree: 'id:wt_root', objective: 'Remote check' },
      { runtime },
      { launcher }
    )
    const upstream = db.getSeatBinding(started.runId, 'upstream')!

    // Importing a failed remote terminal worker_state marks upstream failed and does NOT launch downstream
    importRemoteOwnedItem(
      db,
      server,
      {
        conversationId: link!.conversation_id,
        sequence: 1,
        messageId: 'state_fail_1',
        kind: 'worker_state',
        payload: JSON.stringify({
          v: 1,
          id: 'state_fail_1',
          homeRunId: started.runId,
          peerRunId: 'peer_1',
          dispatch: {
            id: upstream.dispatchId!,
            taskId: upstream.taskId!,
            agent: 'claude',
            status: 'failed',
            workerState: 'failed',
            lastFailure: 'Remote exit 1'
          },
          task: { status: 'failed', result: 'Remote exit 1' },
          correctedUnobservedPrompt: false,
          removed: null
        })
      },
      {
        name: 'Paired Box',
        onAttemptSettled: (s) => notifySettledRemoteWorker(runtime, db, s)
      }
    )
    await vi.waitFor(() => {
      expect(db.getSeatBinding(started.runId, 'upstream')?.status).toBe('failed')
    })
    expect(db.getSeatBinding(started.runId, 'upstream')?.status).toBe('failed')
    expect(db.getSeatBinding(started.runId, 'downstream')?.status).toBe('waiting')
  })

  it('CR-29/CR-30: validates paired-host auto agent, missing remoteRepoId, and preserves remote creation vs existing worktree params', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)

    const badAutoBlueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_bad_auto',
      slug: 'bad-auto',
      name: 'Remote Auto',
      shape: 'hierarchy',
      scope: 'profile',
      seats: [
        {
          id: 'lead',
          role: 'Lead',
          agentId: 'auto',
          brief: 'Test',
          workspaceMode: 'new-child',
          remoteRepoId: 'repo_remote_1',
          hostEnvironmentId: 'env_paired',
          position: { x: 0, y: 0 }
        }
      ],
      edges: [],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    await expect(
      startChartRun({ blueprint: badAutoBlueprint, worktree: 'id:wt_root' }, { runtime })
    ).rejects.toMatchObject({ code: 'agent_unconfigured' })
    expect(db.listChartBackedRuns(10)).toHaveLength(0)

    const missingRepoBlueprint: OrchestrationChartBlueprint = {
      ...badAutoBlueprint,
      id: 'chart_no_repo',
      slug: 'no-repo',
      seats: [
        {
          id: 'lead',
          role: 'Lead',
          agentId: 'claude',
          brief: 'Test',
          workspaceMode: 'new-child',
          hostEnvironmentId: 'env_paired',
          position: { x: 0, y: 0 }
        }
      ]
    }
    await expect(
      startChartRun({ blueprint: missingRepoBlueprint, worktree: 'id:wt_root' }, { runtime })
    ).rejects.toMatchObject({ code: 'invalid_chart' })
    expect(db.listChartBackedRuns(10)).toHaveLength(0)

    const validRemoteCreateBlueprint: OrchestrationChartBlueprint = {
      ...missingRepoBlueprint,
      id: 'chart_ok_remote',
      slug: 'ok-remote',
      seats: [
        {
          id: 'lead',
          role: 'Lead',
          agentId: 'claude',
          brief: 'Test',
          workspaceMode: 'new-child',
          remoteRepoId: 'repo_remote_1',
          hostEnvironmentId: 'env_paired',
          position: { x: 0, y: 0 }
        }
      ]
    }
    const capturedParams: unknown[] = []
    await startChartRun(
      { blueprint: validRemoteCreateBlueprint, worktree: 'id:wt_root' },
      { runtime },
      {
        launcher: async ({ params }) => {
          capturedParams.push(params)
          const d = db.createDispatchContext({
            taskId: params.task!,
            assigneeHandle: 'remote_w1',
            creator: { kind: 'system' },
            maxDepth: 10
          })
          return { state: 'ready', dispatchId: d.id }
        }
      }
    )
    expect(capturedParams[0]).toMatchObject({
      on: 'env_paired',
      worktree: 'new-child',
      repo: 'repo_remote_1'
    })
    expect(
      seatTargetWorktree(
        {
          id: 'r2',
          role: 'Existing',
          agentId: 'claude',
          brief: '',
          workspaceMode: 'existing',
          existingWorkspaceId: 'id:wt_rem',
          hostEnvironmentId: 'env_paired',
          position: { x: 0, y: 0 }
        },
        'wt_root'
      )
    ).toBe('id:wt_rem')
  })

  it('CR-31: keeps start_unknown and outcome_unknown unconfirmed (starting/sent) while preserving dispatch handle', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)
    const run = db.createRun({
      objective: 'Unknown outcome',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: null
    })
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_unk',
      slug: 'unk',
      name: 'Unk',
      shape: 'pipeline',
      scope: 'profile',
      seats: [
        {
          id: 's1',
          role: 'Lead',
          agentId: 'claude',
          brief: 'Go',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        }
      ],
      edges: [],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    db.saveRunBlueprintSnapshot({
      runId: run.id,
      chartId: blueprint.id,
      blueprint,
      launchWorktreeId: 'wt_root'
    })
    const task = db.createTask({ runId: run.id, spec: 'Go' })
    const receipt = await launchSeatWorker({
      runtime,
      db,
      run,
      blueprint,
      seat: blueprint.seats[0]!,
      taskId: task.id,
      callerWorktreeId: 'wt_root',
      ctx: { runtime },
      launcher: async () => {
        const d = db.createDispatchContext({
          taskId: task.id,
          assigneeHandle: 'remote_pending_handle',
          creator: { kind: 'system' },
          maxDepth: 10
        })
        return { state: 'outcome_unknown', dispatchId: d.id, lastError: 'Transport timed out' }
      }
    })
    expect(receipt.status).toBe('sent')
    expect(receipt.dispatchId).toBeTruthy()
    expect(receipt.error).toBe('Transport timed out')
    expect(db.getSeatBinding(run.id, 's1')).toMatchObject({
      status: 'starting',
      agentHandle: 'remote_pending_handle'
    })
  })

  it('CR-32: recovers pending pipeline transitions after mid-advance interruption without double-launching', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_rec',
      slug: 'rec',
      name: 'Recovery',
      shape: 'pipeline',
      scope: 'profile',
      seats: [
        {
          id: 'a',
          role: 'Stage A',
          agentId: 'claude',
          brief: 'A',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        },
        {
          id: 'b',
          role: 'Stage B',
          agentId: 'claude',
          brief: 'B',
          workspaceMode: 'current',
          position: { x: 200, y: 0 }
        }
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b', kind: 'handoff' }],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }

    let launches = 0
    const launcher: ChartSeatWorkerLauncher = async ({ params }) => {
      launches += 1
      const d = db.createDispatchContext({
        taskId: params.task!,
        assigneeHandle: `w_${launches}`,
        creator: { kind: 'system' },
        maxDepth: 10
      })
      return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
    }

    const started = await startChartRun(
      { blueprint, worktree: 'id:wt_root', objective: 'Crash recovery' },
      { runtime },
      { launcher }
    )
    const seatA = db.getSeatBinding(started.runId, 'a')!
    db.completeDispatch(seatA.dispatchId!)
    db.updateTaskStatus(seatA.taskId!, 'completed', 'A finished')
    db.upsertSeatBinding({
      runId: started.runId,
      seatId: 'a',
      taskId: seatA.taskId,
      dispatchId: seatA.dispatchId,
      agentHandle: seatA.agentHandle,
      orcaSessionId: seatA.orcaSessionId,
      status: 'done'
    })
    db.recordPipelineStageTransition({
      runId: started.runId,
      edgeId: 'e_ab',
      triggerDispatchId: seatA.dispatchId!,
      decision: 'advanced',
      launchStatus: 'pending'
    })

    await recoverPendingPipelineAdvances(runtime, db, { launcher })
    expect(launches).toBe(2)
    expect(db.getSeatBinding(started.runId, 'b')?.status).toBe('running')
    expect(
      db.getPipelineStageTransition(started.runId, 'e_ab', seatA.dispatchId!)?.launchStatus
    ).toBe('launched')

    // Re-running recovery must be a no-op (no double launch)
    await recoverPendingPipelineAdvances(runtime, db, { launcher })
    expect(launches).toBe(2)
  })

  it('CR-35: closes only a missing/reset Run stream after resetAll emits chart run invalidation', async () => {
    vi.useFakeTimers()
    try {
      const db = new OrchestrationDb(':memory:')
      openDbs.push(db)
      const runtime = makeStubRuntime(db)
      const blueprint: OrchestrationChartBlueprint = {
        schemaVersion: 1,
        id: 'chart_reset_stream',
        slug: 'reset-stream',
        name: 'Reset Stream',
        shape: 'hierarchy',
        scope: 'profile',
        seats: [
          {
            id: 'lead',
            role: 'Lead',
            agentId: 'claude',
            brief: 'Go',
            workspaceMode: 'current',
            position: { x: 0, y: 0 }
          }
        ],
        edges: [],
        updatedAt: '2026-12-09T00:00:00.000Z'
      }
      const started = await startChartRun(
        { blueprint, worktree: 'id:wt_root', objective: 'Reset stream test' },
        { runtime },
        {
          launcher: async ({ params }) => {
            const d = db.createDispatchContext({
              taskId: params.task!,
              assigneeHandle: 'w_reset',
              creator: { kind: 'system' },
              maxDepth: 10
            })
            return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
          }
        }
      )
      const frames: ChartRunStreamFrame[] = []
      const onMissing = vi.fn(() => frames.push({ type: 'end' }))
      const unsubscribe = subscribeChartRun(
        runtime,
        started.runId,
        (f) => frames.push(f),
        onMissing
      )
      expect(frames.some((f) => f.type === 'snapshot')).toBe(true)

      db.resetAll()
      await vi.advanceTimersByTimeAsync(100)
      expect(onMissing).toHaveBeenCalledTimes(1)
      expect(frames.at(-1)).toEqual({ type: 'end' })
      unsubscribe()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not emit rejected removal settlement after remote task already completed in a join pipeline', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = makeStubRuntime(db)
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_remote_reset_join',
      slug: 'remote-reset-join',
      name: 'Remote Reset After Completion Join',
      shape: 'pipeline',
      scope: 'profile',
      seats: [
        {
          id: 'upstream_a',
          role: 'Remote A',
          agentId: 'claude',
          brief: 'A',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        },
        {
          id: 'upstream_b',
          role: 'Local B',
          agentId: 'claude',
          brief: 'B',
          workspaceMode: 'current',
          position: { x: 0, y: 120 }
        },
        {
          id: 'join_seat',
          role: 'Join',
          agentId: 'claude',
          brief: 'Join A + B',
          workspaceMode: 'current',
          position: { x: 240, y: 60 }
        }
      ],
      edges: [
        { id: 'e_aj', source: 'upstream_a', target: 'join_seat', kind: 'handoff' },
        { id: 'e_bj', source: 'upstream_b', target: 'join_seat', kind: 'handoff' }
      ],
      updatedAt: '2026-12-09T00:00:00.000Z'
    }

    const serverConfig: OrchestrationWorkerServer = {
      environmentId: 'env_r_join',
      name: 'Paired Box',
      peerFingerprint: 'fp_r_join_srv',
      homePeerFingerprint: 'fp_r_join_home',
      pairingRevision: 1
    }
    const server = remoteServerPin(serverConfig)
    let link: ReturnType<typeof openRemoteRunLink> | undefined
    let launches = 0
    const launcher: ChartSeatWorkerLauncher = async ({ params, chartRunLaunch }) => {
      launches += 1
      if (launches === 1) {
        link = openRemoteRunLink(db, chartRunLaunch.run.id, serverConfig)
        reserveRemotePlacement(db, {
          link,
          taskId: params.task!,
          requestKey: 'req_rem_a',
          creator: { kind: 'system' }
        })
        recordRemoteStart(db, {
          conversationId: link.conversation_id,
          taskId: params.task!,
          dispatchId: 'rem_disp_a',
          requestKey: 'req_rem_a',
          peerRunId: 'peer_join_1',
          agent: 'claude'
        })
        return { state: 'ready', dispatchId: 'rem_disp_a' }
      }
      const d = db.createDispatchContext({
        taskId: params.task!,
        assigneeHandle: `w_${launches}`,
        creator: { kind: 'system' },
        maxDepth: 10
      })
      return { state: 'ready', dispatchId: d.id, assigneeHandle: d.assignee_handle }
    }

    const started = await startChartRun(
      { blueprint, worktree: 'id:wt_root', objective: 'Remote reset join check' },
      { runtime },
      { launcher }
    )
    const seatA = db.getSeatBinding(started.runId, 'upstream_a')!
    const seatB = db.getSeatBinding(started.runId, 'upstream_b')!

    const onAttemptSettled = vi.fn((s) => notifySettledRemoteWorker(runtime, db, s))
    importRemoteOwnedItem(
      db,
      server,
      {
        conversationId: link!.conversation_id,
        sequence: 1,
        messageId: 'state_done_a',
        kind: 'worker_state',
        payload: JSON.stringify({
          v: 1,
          id: 'state_done_a',
          homeRunId: started.runId,
          peerRunId: 'peer_join_1',
          dispatch: {
            id: seatA.dispatchId!,
            taskId: seatA.taskId!,
            agent: 'claude',
            status: 'completed',
            workerState: 'completed',
            lastFailure: null
          },
          task: { status: 'completed', result: 'A finished cleanly' },
          correctedUnobservedPrompt: false,
          removed: null
        })
      },
      { name: 'Paired Box', onAttemptSettled }
    )
    await vi.waitFor(() => {
      expect(db.getSeatBinding(started.runId, 'upstream_a')?.status).toBe('done')
    })
    expect(onAttemptSettled).toHaveBeenCalledTimes(1)

    // Paired server reset queues a removal snapshot for the already-completed dispatch.
    onAttemptSettled.mockClear()
    importRemoteOwnedItem(
      db,
      server,
      {
        conversationId: link!.conversation_id,
        sequence: 2,
        messageId: 'state_removed_after_done_a',
        kind: 'worker_state',
        payload: JSON.stringify({
          v: 1,
          id: 'state_removed_after_done_a',
          homeRunId: started.runId,
          peerRunId: 'peer_join_1',
          dispatch: {
            id: seatA.dispatchId!,
            taskId: seatA.taskId!,
            agent: 'claude',
            status: 'failed',
            workerState: 'failed',
            lastFailure: 'Removed on server reset'
          },
          task: { status: 'failed', result: 'Removed on server reset' },
          correctedUnobservedPrompt: false,
          removed: { reason: 'Removed on server reset' }
        })
      },
      { name: 'Paired Box', onAttemptSettled }
    )
    expect(onAttemptSettled).not.toHaveBeenCalled()
    expect(db.getTask(seatA.taskId!)?.status).toBe('completed')
    expect(db.getSeatBinding(started.runId, 'upstream_a')?.status).toBe('done')

    // Completing upstream_b advances into join_seat without being blocked by the reset removal.
    db.completeDispatch(seatB.dispatchId!)
    await onWorkerDonePipelineAdvance(
      runtime,
      db,
      {
        runId: started.runId,
        dispatchId: seatB.dispatchId!,
        taskId: seatB.taskId!,
        outcome: 'succeeded',
        summary: 'B ok'
      },
      { launcher }
    )
    expect(db.getSeatBinding(started.runId, 'join_seat')?.status).toBe('running')
  })
})
