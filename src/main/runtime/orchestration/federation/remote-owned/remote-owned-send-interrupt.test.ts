import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationDb } from '../../db/orchestration-db'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import type { OrchestrationWorkerServer } from '../environment-transport'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import { routeRemoteOwnedCall } from './remote-owned-route'

describe('remote-owned orchestration.send --interrupt', () => {
  let db: OrchestrationDb
  const resolveServer = vi.fn()
  const callServer = vi.fn()
  let runtime: OrcaRuntimeService
  let ctx: RpcContext

  const SERVER: OrchestrationWorkerServer = {
    environmentId: 'env_peer',
    name: 'LinuxBox',
    peerFingerprint: 'fp_peer',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  }

  function seedRemoteDispatch(dispatchId = 'ctx_remote_1') {
    const run = db.createRun({
      objective: 'remote',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:leaf'
    })
    const link = openRemoteRunLink(db, run.id, SERVER)
    adoptRemoteAttempt(db, link, {
      taskId: 'task_remote_1',
      dispatchId,
      worktreeId: 'wt_1'
    })
    return { run, link, dispatchId }
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    resolveServer.mockReset().mockResolvedValue(SERVER)
    callServer.mockReset().mockResolvedValue({ message: { id: 'msg_remote_1' } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stubs only the members routeRemoteOwnedCall reads.
    runtime = {
      getOrchestrationDb: () => db,
      resolveOrchestrationWorkerServer: resolveServer,
      callOrchestrationWorkerServer: callServer,
      readMachineName: () => 'Mac',
      getRuntimeId: () => 'rt_local',
      notifyMessageArrived: () => {}
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local coordinator context for routeRemoteOwnedCall.
    ctx = { runtime } as unknown as RpcContext
  })

  afterEach(() => db.close())

  it('forwards interrupt: true over the remote send route with no extra status fetch when cached', async () => {
    const { dispatchId } = seedRemoteDispatch()
    getOrchestrationPeerCapabilityCache(runtime).remember(
      SERVER.peerFingerprint,
      'rt_peer',
      ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY,
      true
    )

    const method = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    const params = {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Stop now',
      body: 'New task',
      interrupt: true
    }
    const routed = await routeRemoteOwnedCall(
      runtime,
      method,
      { id: 'r1', authToken: '', method: 'orchestration.send', params },
      params,
      ctx
    )

    expect(routed).toMatchObject({ handled: true, result: { message: { id: 'msg_remote_1' } } })
    expect(callServer).toHaveBeenCalledTimes(1)
    expect(callServer).toHaveBeenCalledWith(
      SERVER.environmentId,
      'orchestration.send',
      expect.objectContaining({
        to: `dispatch:${dispatchId}`,
        subject: 'Stop now',
        body: 'New task',
        interrupt: true
      }),
      expect.any(Number),
      expect.anything(),
      expect.anything()
    )
  })

  it('refuses --interrupt clearly when the paired server is an older runtime', async () => {
    const { dispatchId } = seedRemoteDispatch()
    getOrchestrationPeerCapabilityCache(runtime).remember(
      SERVER.peerFingerprint,
      'rt_peer_old',
      ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY,
      false
    )

    const method = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    const params = {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Stop now',
      body: 'New task',
      interrupt: true
    }

    await expect(
      routeRemoteOwnedCall(
        runtime,
        method,
        { id: 'r2', authToken: '', method: 'orchestration.send', params },
        params,
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message:
        "LinuxBox's Orca doesn't support orchestration send --interrupt yet. No effects were applied."
    })
    expect(callServer).not.toHaveBeenCalled()
  })
})
