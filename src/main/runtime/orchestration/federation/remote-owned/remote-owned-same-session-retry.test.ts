import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'

const SAME_SESSION = 'orchestration.retry-in-retained-session.v1'
const CONTRACT = 'orchestration.contract.v1'
const REMOTE_OWNED = 'orchestration.remote-owned-workers.v1'
const REPLACEMENT = 'pty-worker:22222222-2222-4222-8222-222222222222'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

type Attempt = { taskId: string; dispatchId: string; resourceId: string }
type Write = { to: string; data: 'paste' | 'enter' }

describe('worker-start --on --same-session through both Orcas RPC boundaries', () => {
  let home: WorkerReleaseFixture
  let server: WorkerReleaseFixture
  let host: {
    runtimeId: string
    older: boolean
    restartBeforeSend?: { older: boolean }
  }
  let homeRpc: RpcDispatcher
  let serverRpc: RpcDispatcher
  let calls = 0
  let writes: Write[] = []
  let paneProcess: string
  let beforePaste: (() => void) | undefined

  beforeEach(() => {
    host = { runtimeId: 'rt_server_1', older: false }
    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => SERVER,
      list: async () => [{ environmentId: SERVER.environmentId, name: SERVER.name }],
      hasEnvironment: () => true,
      call: async (_selector, method, params, _timeoutMs, envelope, _revision, send) => {
        calls += 1
        if (method === 'status.get') {
          const capabilities = [CONTRACT, REMOTE_OWNED, ...(host.older ? [] : [SAME_SESSION])]
          return {
            id: `status_${calls}`,
            ok: true,
            result: { runtimeId: host.runtimeId, capabilities },
            _meta: { runtimeId: host.runtimeId }
          } satisfies RuntimeRpcResponse<unknown>
        }
        if (host.restartBeforeSend && send?.expectedRuntimeId) {
          host.older = host.restartBeforeSend.older
          host.restartBeforeSend = undefined
          host.runtimeId = `${host.runtimeId}_restarted`
        }
        if (send?.expectedRuntimeId && send.expectedRuntimeId !== host.runtimeId) {
          return {
            id: `changed_${calls}`,
            ok: false,
            error: { code: 'runtime_environment_changed', message: 'Runtime changed.' }
          } satisfies RuntimeRpcResponse<unknown>
        }
        const { reuseRetainedSession: _dropped, ...known } = Object(params)
        return serverRpc.dispatch(
          {
            id: `from_home_${calls}`,
            authToken: 'home-token',
            method,
            params: host.older ? known : params,
            ...envelope,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: 'fp_home',
            pairedDeviceId: 'device_home',
            clientKind: 'runtime'
          }
        )
      }
    }
    home = createWorkerReleaseFixture({ orchestrationEnvironmentTransport: transport })
    home.runtime.stopOrchestrationFederationRelay()
    server = createWorkerReleaseFixture()
    writes = []
    beforePaste = undefined
    paneProcess = workerIncarnation
    vi.mocked(server.runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? paneProcess : null
    )
    vi.mocked(server.runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
      handle === 'term_worker'
        ? {
            runtimeId: 'rt_server_1',
            terminalHandle: handle,
            ptyId: 'pty_worker',
            worktreeId: 'repo::worktree',
            processIncarnation: paneProcess,
            paneKey: workerPaneKey,
            launchTokenHash: null,
            hostScope: { kind: 'local', hostId: 'local' }
          }
        : null
    )
    vi.spyOn(server.runtime, 'getTerminalPromptRequestBinding').mockImplementation(() => ({
      ptyId: 'pty_worker',
      processIncarnation: paneProcess.split(':')[1]!,
      generation: 1
    }))
    vi.spyOn(server.runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
    vi.mocked(server.runtime.sendTerminalAgentPrompt).mockImplementation(
      async (handle, _prompt, options) => {
        beforePaste?.()
        await options.beforeWrite?.('pty_worker')
        const current = server.runtime.getTerminalPromptRequestBinding(handle)
        if (
          options.expectedBinding &&
          (current.ptyId !== options.expectedBinding.ptyId ||
            current.processIncarnation !== options.expectedBinding.processIncarnation)
        ) {
          throw new Error('terminal_handle_stale')
        }
        writes.push({ to: paneProcess, data: 'paste' })
        writes.push({ to: paneProcess, data: 'enter' })
        return { handle, accepted: true, bytesWritten: 1 }
      }
    )
    vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    homeRpc = new RpcDispatcher({ runtime: home.runtime, methods: ORCHESTRATION_METHODS })
    serverRpc = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  })

  afterEach(() => {
    home.runtime.stopOrchestrationFederationRelay()
    server.runtime.stopOrchestrationFederationRelay()
    vi.restoreAllMocks()
    home.db.close()
    server.db.close()
  })

  async function startOnHome(params: Record<string, unknown>, requestId: string) {
    const response = await homeRpc.dispatch(
      {
        id: requestId,
        authToken: 'local',
        method: 'orchestration.workerStart',
        params: { from: 'term_coord', on: 'server', worktree: 'id:repo::worktree', ...params },
        orchestrationRequestId: requestId,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      {}
    )
    if (!response.ok) {
      throw Object.assign(new Error(response.error.message), { code: response.error.code })
    }
    return response.result
  }

  function dispatchIdOf(receipt: unknown): string {
    if (!isStartReceipt(receipt)) {
      throw new Error('expected a start receipt')
    }
    return receipt.dispatchId
  }

  function relayHome(dispatchId: string): void {
    const conversationId = getRemoteDispatch(home.db, dispatchId)!.conversation_id
    for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
      importRemoteOwnedItem(home.db, remoteServerPin(SERVER), {
        conversationId,
        sequence: item.sequence,
        messageId: item.message_id,
        kind: item.kind,
        payload: item.payload
      })
    }
  }

  async function seedFailedRemoteAttempt(keepOpen = false): Promise<Attempt> {
    const first = await startOnHome({ spec: 'fix the bug', agent: 'codex' }, 'req_first')
    const dispatchId = dispatchIdOf(first)
    const taskId = getRemoteDispatch(home.db, dispatchId)!.task_id
    const resourceId = server.db.getWorkerTerminalResourceByOwner(dispatchId)!.id
    if (keepOpen) {
      server.db.retainWorkerTerminalResource(dispatchId)
    }
    server.db.settleWorkerReport({
      taskId,
      dispatchId,
      outcome: 'failed',
      result: 'failed first try'
    })
    relayHome(dispatchId)
    writes = []
    return { taskId, dispatchId, resourceId }
  }

  it('retries the same Task in the same retained session and preserves user_requested keep-open', async () => {
    const first = await seedFailedRemoteAttempt(true)
    const retry = await startOnHome(
      { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
      'req_retry'
    )
    const retryDispatchId = dispatchIdOf(retry)
    const resource = server.db.getWorkerTerminalResource(first.resourceId)!

    expect(retryDispatchId).not.toBe(first.dispatchId)
    expect(resource.owner_dispatch_id).toBe(retryDispatchId)
    expect(resource.terminal_handle).toBe('term_worker')
    expect(resource.ownership_state).toBe('owned')
    expect(resource.release_state).toBe('retained')
    expect(resource.retained_reason).toBe('user_requested')
    expect(writes).toEqual([
      { to: workerIncarnation, data: 'paste' },
      { to: workerIncarnation, data: 'enter' }
    ])
  })

  it('refuses when the pane was reassigned to a foreign Run (C1-1)', async () => {
    const first = await seedFailedRemoteAttempt()
    paneProcess = REPLACEMENT
    const foreignTask = server.db.createTask({ spec: 'other work', runId: server.activeRunId })
    const foreign = await server.call('orchestration.workerStart', {
      task: foreignTask.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    expect(foreign).toMatchObject({ state: 'ready' })
    writes = []

    await expect(
      startOnHome(
        { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
        'req_foreign'
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(server.db.getWorkerTerminalResource(first.resourceId)?.owner_dispatch_id).toBe(
      first.dispatchId
    )
    expect(writes).toEqual([])
  })

  it('refuses before writing if the process is replaced after bind (C2-1)', async () => {
    const first = await seedFailedRemoteAttempt()
    beforePaste = () => {
      paneProcess = REPLACEMENT
    }

    const receipt = await startOnHome(
      { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
      'req_post_bind_replace'
    )

    expect(receipt).toMatchObject({ state: 'failed', failedStage: 'dispatch_input' })
    expect(writes).toEqual([])
  })

  it('fails closed when the retained session is asleep (N2 deferred)', async () => {
    const first = await seedFailedRemoteAttempt()
    vi.spyOn(server.runtime, 'sleptAgentProcessIncarnation').mockReturnValue(workerIncarnation)

    await expect(
      startOnHome(
        { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
        'req_slept'
      )
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })
    expect(server.db.getWorkerTerminalResource(first.resourceId)?.owner_dispatch_id).toBe(
      first.dispatchId
    )
    expect(writes).toEqual([])
  })

  it('refuses unsent when a cached capable server restarts downgraded before send (C1-3)', async () => {
    const first = await seedFailedRemoteAttempt()
    // Warm the peer capability cache with a positive result for the old incarnation.
    await getOrchestrationPeerCapabilityCache(home.runtime).resolve({
      peerFingerprint: SERVER.peerFingerprint,
      expectedRuntimeEpoch: null,
      capability: SAME_SESSION,
      probe: async () => ({
        runtimeId: host.runtimeId,
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [CONTRACT, REMOTE_OWNED, SAME_SESSION]
      })
    })
    host.restartBeforeSend = { older: true }

    await expect(
      startOnHome(
        { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
        'req_downgraded'
      )
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(server.db.getWorkerTerminalResource(first.resourceId)?.owner_dispatch_id).toBe(
      first.dispatchId
    )
    expect(writes).toEqual([])
  })

  it('reserves custody in claim so a pre-bind failure does not strand a subsequent retry (C2-2)', async () => {
    const first = await seedFailedRemoteAttempt()
    vi.mocked(server.runtime.waitForTerminal).mockRejectedValueOnce(new Error('not ready yet'))

    const failedRetry = await startOnHome(
      { task: first.taskId, retryOf: first.dispatchId, reuseRetainedSession: true },
      'req_pre_bind_fail'
    )
    const failedDispatchId = dispatchIdOf(failedRetry)
    expect(failedRetry).toMatchObject({ state: 'failed' })
    expect(server.db.getWorkerTerminalResource(first.resourceId)?.owner_dispatch_id).toBe(
      failedDispatchId
    )
    relayHome(failedDispatchId)

    const secondRetry = await startOnHome(
      { task: first.taskId, retryOf: failedDispatchId, reuseRetainedSession: true },
      'req_after_pre_bind_fail'
    )
    const secondDispatchId = dispatchIdOf(secondRetry)
    expect(server.db.getWorkerTerminalResource(first.resourceId)?.owner_dispatch_id).toBe(
      secondDispatchId
    )
    expect(writes).toEqual([
      { to: workerIncarnation, data: 'paste' },
      { to: workerIncarnation, data: 'enter' }
    ])
  })
})
