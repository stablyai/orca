import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationDb } from '../../db/orchestration-db'
import { closeRemoteRunLink, openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { sendOnVerifiedFederationRuntime } from '../federation-send-interrupt-capability'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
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

  it('forwards interrupt: true over the remote send route with no extra status fetch or resolver call', async () => {
    const { dispatchId } = seedRemoteDispatch()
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

  it('refuses a closed remote link locally with zero network calls', async () => {
    const { link, dispatchId } = seedRemoteDispatch()
    closeRemoteRunLink(db, link.conversation_id, 'Re-paired', () => {})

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
    ).rejects.toMatchObject({ code: 'remote_link_closed' })
    expect(callServer).not.toHaveBeenCalled()
  })

  it('re-verifies on paired server downgrade and refuses --interrupt before sending', async () => {
    const verifiedRuntimeIds = new Map([['env_peer', 'rt_new']])
    const verifiedCapabilities = new Map<string, ReadonlySet<string>>([
      ['env_peer', new Set([ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY])]
    ])
    const send = vi.fn().mockResolvedValueOnce({
      id: 'r1',
      ok: false as const,
      error: { code: 'runtime_environment_changed', message: 'Runtime restarted' }
    })
    const verify = vi.fn(async () => {
      verifiedRuntimeIds.set('env_peer', 'rt_downgraded')
      verifiedCapabilities.set('env_peer', new Set())
      return 'rt_downgraded'
    })

    await expect(
      sendOnVerifiedFederationRuntime({
        selector: 'env_peer',
        method: 'orchestration.send',
        params: { to: 'dispatch:ctx_1', subject: 'Stop', interrupt: true },
        verifiedRuntimeIds,
        verifiedCapabilities,
        send,
        verify
      })
    ).rejects.toMatchObject({ code: 'unsupported_capability' })

    expect(send).toHaveBeenCalledTimes(1)
    expect(verify).toHaveBeenCalledTimes(1)
  })

  it('does not cache a missing capability refusal across a paired server upgrade', async () => {
    const verifiedRuntimeIds = new Map([['env_peer', 'rt_old']])
    const verifiedCapabilities = new Map<string, ReadonlySet<string>>([['env_peer', new Set()]])
    const send = vi.fn().mockResolvedValueOnce({
      id: 'r2',
      ok: true as const,
      result: { message: { id: 'msg_upgraded' } }
    })
    const verify = vi.fn(async () => {
      verifiedRuntimeIds.set('env_peer', 'rt_upgraded')
      verifiedCapabilities.set(
        'env_peer',
        new Set([ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY])
      )
      return 'rt_upgraded'
    })

    const result = await sendOnVerifiedFederationRuntime({
      selector: 'env_peer',
      method: 'orchestration.send',
      params: { to: 'dispatch:ctx_1', subject: 'Stop', interrupt: true },
      verifiedRuntimeIds,
      verifiedCapabilities,
      send,
      verify
    })

    expect(result).toMatchObject({ ok: true, result: { message: { id: 'msg_upgraded' } } })
    expect(verify).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('rt_upgraded')
  })
})
