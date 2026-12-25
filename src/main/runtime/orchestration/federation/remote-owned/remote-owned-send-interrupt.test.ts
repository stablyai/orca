import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION,
  ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY,
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationDb } from '../../db/orchestration-db'
import { closeRemoteRunLink, openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'
import { sendOnVerifiedFederationRuntime } from '../federation-send-interrupt-capability'
import { RuntimeOrchestrationFederation } from '../runtime-orchestration-federation'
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

  it('sends plain mail once after re-verifying a paired server downgrade', async () => {
    const verifiedRuntimeIds = new Map([['env_peer', 'rt_new']])
    const verifiedInterruptSupport = new Map([['env_peer', true]])
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'r1',
        ok: false as const,
        error: { code: 'runtime_environment_changed', message: 'Runtime restarted' }
      })
      .mockResolvedValueOnce({
        id: 'r2',
        ok: true as const,
        result: { message: { id: 'msg_old' } }
      })
    const verify = vi.fn(async () => ({
      runtimeId: 'rt_downgraded',
      supportsSendInterrupt: false
    }))
    const plain = { to: 'dispatch:ctx_1', subject: 'Stop', body: 'New plan' }
    const params = { ...plain, interrupt: true }

    const result = await sendOnVerifiedFederationRuntime({
      selector: 'env_peer',
      method: 'orchestration.send',
      params,
      verifiedRuntimeIds,
      verifiedInterruptSupport,
      send,
      verify
    })

    expect(result).toMatchObject({
      ok: true,
      result: {
        message: { id: 'msg_old' },
        interrupt: 'not available for this agent (delivered as normal mail)'
      }
    })
    expect(send.mock.calls).toEqual([
      ['rt_new', params],
      ['rt_downgraded', plain]
    ])
    expect(verify).toHaveBeenCalledTimes(1)
  })

  it('does not cache a missing capability across a paired server upgrade', async () => {
    const verifiedRuntimeIds = new Map([['env_peer', 'rt_old']])
    const verifiedInterruptSupport = new Map<string, boolean>([['env_peer', false]])
    const send = vi.fn().mockResolvedValueOnce({
      id: 'r2',
      ok: true as const,
      result: { message: { id: 'msg_upgraded' } }
    })
    const verify = vi.fn(async () => {
      verifiedRuntimeIds.set('env_peer', 'rt_upgraded')
      verifiedInterruptSupport.set('env_peer', true)
      return { runtimeId: 'rt_upgraded', supportsSendInterrupt: true }
    })

    const result = await sendOnVerifiedFederationRuntime({
      selector: 'env_peer',
      method: 'orchestration.send',
      params: { to: 'dispatch:ctx_1', subject: 'Stop', interrupt: true },
      verifiedRuntimeIds,
      verifiedInterruptSupport,
      send,
      verify
    })

    expect(result).toMatchObject({ ok: true, result: { message: { id: 'msg_upgraded' } } })
    expect(verify).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('rt_upgraded', expect.objectContaining({ interrupt: true }))
  })

  it('retries once when a cold paired send observes runtime_environment_changed', async () => {
    const verifiedRuntimeIds = new Map<string, string>()
    const verifiedInterruptSupport = new Map<string, boolean>()
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'r1',
        ok: false as const,
        error: { code: 'runtime_environment_changed', message: 'Restarted' }
      })
      .mockResolvedValueOnce({
        id: 'r2',
        ok: true as const,
        result: { message: { id: 'msg_rechecked' } }
      })
    const verify = vi
      .fn()
      .mockResolvedValueOnce({ runtimeId: 'rt_1', supportsSendInterrupt: true })
      .mockResolvedValueOnce({ runtimeId: 'rt_2', supportsSendInterrupt: true })

    const result = await sendOnVerifiedFederationRuntime({
      selector: 'env_peer',
      method: 'orchestration.send',
      params: { to: 'dispatch:ctx_1', subject: 'Stop', interrupt: true },
      verifiedRuntimeIds,
      verifiedInterruptSupport,
      send,
      verify
    })

    expect(result).toMatchObject({ ok: true, result: { message: { id: 'msg_rechecked' } } })
    expect(verify).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenNthCalledWith(2, 'rt_2', expect.objectContaining({ interrupt: true }))
  })

  it('pins receipt recovery to a peer that enforces the replay-only version', async () => {
    const capabilities: string[] = [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY]
    const call = vi.fn(async () => ({
      id: 'response',
      ok: true as const,
      result: { capabilities },
      _meta: { runtimeId: 'rt_peer' }
    }))
    const federation = new RuntimeOrchestrationFederation(runtime, { resolve: () => SERVER, call })
    const envelope = {
      orchestrationRequestId: 'req_start',
      orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
    }
    const recover = () =>
      federation.callWorkerServer('env_peer', 'orchestration.workerStart', {}, 1000, envelope)
    try {
      await expect(recover()).rejects.toMatchObject({ code: 'orchestration_migration_required' })
      expect(call).toHaveBeenCalledOnce()
      capabilities.push(ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY)
      await recover()
      expect(call).toHaveBeenLastCalledWith(
        'env_peer',
        'orchestration.workerStart',
        {},
        1000,
        envelope,
        undefined,
        { expectedRuntimeId: 'rt_peer' }
      )
    } finally {
      federation.stopRelay()
    }
  })

  it('rechecks replay support if the worker server restarts before the send', async () => {
    let incarnation = 0
    const call: OrchestrationEnvironmentTransport['call'] = async (_id, method) => {
      if (method === 'status.get') {
        incarnation++
        return {
          id: 'probe',
          ok: true,
          result: {
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ...(incarnation === 1 ? [ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY] : [])
            ]
          },
          _meta: { runtimeId: `rt_${incarnation}` }
        }
      }
      return {
        id: 'start',
        ok: false,
        error: { code: 'runtime_environment_changed', message: 'restarted' },
        _meta: { runtimeId: 'rt_2' }
      }
    }
    const federation = new RuntimeOrchestrationFederation(runtime, { resolve: () => SERVER, call })
    try {
      await expect(
        federation.callWorkerServer('env_peer', 'orchestration.workerStart', {}, 1000, {
          orchestrationRequestId: 'req_start',
          orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
        })
      ).rejects.toMatchObject({ code: 'orchestration_migration_required' })
    } finally {
      federation.stopRelay()
    }
  })

  it('clears cached host verification and interrupt support immediately on host removal without waiting for a failed relay', async () => {
    const removedListeners = new Set<(id: string) => void>()
    let statusCalls = 0
    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => SERVER,
      onEnvironmentRemoved: (listener) => {
        removedListeners.add(listener)
        return () => removedListeners.delete(listener)
      },
      call: vi.fn(async (_selector, method) => {
        if (method === 'status.get') {
          statusCalls += 1
          return {
            id: `status_${statusCalls}`,
            ok: true as const,
            result: {
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY
              ]
            },
            _meta: { runtimeId: `rt_${statusCalls}` }
          }
        }
        return {
          id: 'send_1',
          ok: true as const,
          result: { message: { id: 'msg_1' } },
          _meta: { runtimeId: `rt_${statusCalls}` }
        }
      })
    }
    const federation = new RuntimeOrchestrationFederation(runtime, transport)

    try {
      // First call probes status.get once and caches both runtimeId and interrupt support.
      await federation.callWorkerServer('env_peer', 'orchestration.send', {
        to: 'dispatch:ctx_1',
        subject: 'First',
        interrupt: true
      })
      expect(statusCalls).toBe(1)

      // Removing the paired host clears its cache immediately even with no relay active.
      for (const listener of removedListeners) {
        listener('env_peer')
      }

      // A subsequent call must re-probe status.get rather than reusing the removed host's cache.
      await federation.callWorkerServer('env_peer', 'orchestration.send', {
        to: 'dispatch:ctx_1',
        subject: 'After re-add',
        interrupt: true
      })
      expect(statusCalls).toBe(2)
    } finally {
      federation.stopRelay()
    }
  })
})
