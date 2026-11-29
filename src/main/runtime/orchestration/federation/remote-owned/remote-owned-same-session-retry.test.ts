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
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'

// Hardcoded: the wire names a server advertises, as an older or newer peer sees them.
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

type Failure = { code: string }

/** The paired server's state the home's transport reaches: which incarnation runs, and whether it
 *  is an older Orca, which drops the flag it does not know and does not advertise it. */
type ServerHost = { runtimeId: string; older: boolean }

describe('worker-start --on --same-session through both Orcas’ RPC boundaries', () => {
  let home: WorkerReleaseFixture
  let server: WorkerReleaseFixture
  let host: ServerHost
  let homeRpc: RpcDispatcher
  let serverRpc: RpcDispatcher
  let calls = 0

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
          } as RuntimeRpcResponse<unknown>
        }
        // As the real transport: a request pinned to another incarnation never leaves.
        if (send?.expectedRuntimeId && send.expectedRuntimeId !== host.runtimeId) {
          return {
            id: `changed_${calls}`,
            ok: false,
            error: { code: 'runtime_environment_changed', message: 'Runtime changed.' }
          } as RuntimeRpcResponse<unknown>
        }
        const { reuseRetainedSession: _dropped, ...known } = Object(params)
        return (await serverRpc.dispatch(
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
        )) as RuntimeRpcResponse<unknown>
      }
    }
    home = createWorkerReleaseFixture({ orchestrationEnvironmentTransport: transport })
    server = createWorkerReleaseFixture()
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

  /** worker-start on the home, as its CLI sends it. */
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

  /** A Task placed on the server whose attempt there failed, its session still held; the failure
   *  reaches the home the way its relay brings it. */
  async function failedOnServer(): Promise<{
    taskId: string
    dispatchId: string
    resourceId: string
  }> {
    const started = await startOnHome({ spec: 'server work', agent: 'codex' }, 'req_first')
    if (!isStartReceipt(started) || !('taskId' in started) || typeof started.taskId !== 'string') {
      throw new Error('expected a start receipt from the server')
    }
    const failed = { taskId: started.taskId, dispatchId: started.dispatchId }
    server.db.settleWorkerReport({ ...failed, outcome: 'failed', result: 'worker failed' })
    const conversationId = getRemoteDispatch(home.db, failed.dispatchId)!.conversation_id
    for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
      importRemoteOwnedItem(home.db, remoteServerPin(SERVER), {
        conversationId,
        sequence: item.sequence,
        messageId: item.message_id,
        kind: item.kind,
        payload: item.payload
      })
    }
    const resource = server.db.getWorkerTerminalResourceByOwner(failed.dispatchId)!
    expect(resource).toMatchObject({ ownership_state: 'owned', release_state: 'not_requested' })
    return { ...failed, resourceId: resource.id }
  }

  function retry(failed: { taskId: string; dispatchId: string }, requestId: string) {
    return startOnHome(
      { task: failed.taskId, retryOf: failed.dispatchId, reuseRetainedSession: true },
      requestId
    )
  }

  /** What a refused retry must leave: no attempt after the failed one, its session untouched. */
  function expectNothingStarted(failed: {
    taskId: string
    dispatchId: string
    resourceId: string
  }) {
    expect(server.db.getDispatchContext(failed.taskId)?.id).toBe(failed.dispatchId)
    expect(server.db.getWorkerTerminalResource(failed.resourceId)).toMatchObject({
      owner_dispatch_id: failed.dispatchId,
      ownership_state: 'owned'
    })
    expect(home.db.getTask(failed.taskId)?.status).toBe('failed')
  }

  /** The process in the worker's pane exits and another one starts in it. */
  function replaceProcess(): void {
    vi.mocked(server.runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? REPLACEMENT : null
    )
    vi.mocked(server.runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
      handle === 'term_worker'
        ? ({
            terminalHandle: handle,
            paneKey: workerPaneKey,
            processIncarnation: REPLACEMENT,
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : null
    )
  }

  it('starts the retry in the same session, and a repeated request starts nothing more', async () => {
    const failed = await failedOnServer()
    const retried = await retry(failed, 'req_same')
    const again = await retry(failed, 'req_same')

    expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })
    expect(again).toMatchObject({ dispatchId: (retried as { dispatchId: string }).dispatchId })
    const latest = server.db.getDispatchContext(failed.taskId)!
    expect(latest.retry_of_dispatch_id).toBe(failed.dispatchId)
    expect(latest.assignee_handle).toBe('term_worker')
    // The failed attempt's own session row, moved to the retry, not a fresh agent's new row.
    expect(server.db.getWorkerTerminalResourceByOwner(latest.id)).toMatchObject({
      id: failed.resourceId,
      process_incarnation: workerIncarnation,
      ownership_state: 'owned'
    })
    expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')
  })

  it('takes a session the person kept open', async () => {
    const failed = await failedOnServer()
    server.db.retainWorkerTerminalResource(failed.dispatchId)
    expect(server.db.getWorkerTerminalResource(failed.resourceId)?.release_state).toBe('retained')

    await expect(retry(failed, 'req_kept')).resolves.toMatchObject({ state: 'ready' })
    const latest = server.db.getDispatchContext(failed.taskId)!
    expect(server.db.getWorkerTerminalResourceByOwner(latest.id)?.id).toBe(failed.resourceId)
  })

  it('refuses a session whose pane another Run was given since', async () => {
    const failed = await failedOnServer()
    replaceProcess()
    // A coordinator on the server, in its own Run, starts a worker in the same pane's new process.
    const foreignTask = server.db.createTask({ spec: 'foreign', runId: server.activeRunId })
    const foreign = await server.call('orchestration.workerStart', {
      task: foreignTask.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    expect(foreign).toMatchObject({ state: 'ready' })
    const foreignResource = server.db.getWorkerTerminalResourceByOwner(
      (foreign as { dispatchId: string }).dispatchId
    )

    await expect(retry(failed, 'req_foreign')).rejects.toMatchObject<Failure>({
      code: 'forbidden'
    })
    expectNothingStarted(failed)
    expect(
      server.db.getWorkerTerminalResourceByOwner((foreign as { dispatchId: string }).dispatchId)
    ).toEqual(foreignResource)
  })

  it('refuses a session whose process was replaced, before any attempt exists', async () => {
    const failed = await failedOnServer()
    replaceProcess()

    await expect(retry(failed, 'req_replaced')).rejects.toMatchObject<Failure>({
      code: 'worker_identity_changed'
    })
    expectNothingStarted(failed)
  })

  it.each(['replaced', 'released'])(
    'starts nothing in a session %s while the retry is admitted',
    async (change) => {
      const failed = await failedOnServer()
      // The admission's last await before the claim asks whether the pane still runs an agent.
      vi.mocked(server.runtime.isTerminalRunningAgent).mockImplementationOnce(async () => {
        if (change === 'released') {
          server.db.requestWorkerTerminalRelease(failed.dispatchId)
        } else {
          replaceProcess()
        }
        return true
      })

      await expect(retry(failed, `req_admit_${change}`)).rejects.toMatchObject<Failure>({
        code: change === 'released' ? 'terminal_busy' : 'worker_identity_changed'
      })
      expect(server.db.getDispatchContext(failed.taskId)?.id).toBe(failed.dispatchId)
      expect(server.db.getWorkerTerminalResource(failed.resourceId)?.owner_dispatch_id).toBe(
        failed.dispatchId
      )
    }
  )

  it.each(['replaced', 'released'])(
    'hands nothing to a session %s between the claim and the hand-over',
    async (change) => {
      const failed = await failedOnServer()
      // Waking a reused agent is the last await before the start binds the pane and sends the brief.
      vi.spyOn(server.runtime, 'wakeSleptAgentHandle').mockImplementationOnce(() => {
        if (change === 'released') {
          server.db.requestWorkerTerminalRelease(failed.dispatchId)
        } else {
          replaceProcess()
        }
        return null
      })

      const retried = await retry(failed, `req_bind_${change}`)

      expect(retried).toMatchObject({ state: 'failed' })
      const latest = server.db.getDispatchContext(failed.taskId)!
      expect(latest.id).not.toBe(failed.dispatchId)
      // Never bound: no brief can reach the pane, and the failed attempt keeps its session row.
      expect(latest.assignee_handle).toBeNull()
      expect(server.db.getWorkerTerminalResourceByOwner(latest.id)).toBeUndefined()
      expect(server.db.getWorkerTerminalResource(failed.resourceId)?.owner_dispatch_id).toBe(
        failed.dispatchId
      )
    }
  )

  it('is refused by an older server, with nothing started there', async () => {
    host.older = true
    const failed = await failedOnServer()

    await expect(retry(failed, 'req_older')).rejects.toBeDefined()
    expectNothingStarted(failed)
  })

  it('is refused when the server restarted onto an older Orca after it was seen to support it', async () => {
    const failed = await failedOnServer()
    // The first retry's checks saw this incarnation support the flag; it then restarts older.
    host.runtimeId = 'rt_server_2'
    host.older = true

    await expect(retry(failed, 'req_downgraded')).rejects.toMatchObject<Failure>({
      code: 'incompatible_runtime'
    })
    expectNothingStarted(failed)
  })

  it('is refused for a start this computer runs for its own coordinator', async () => {
    const failed = await server.startSettledWorker('failed')

    await expect(
      server.call('orchestration.workerStart', {
        task: failed.taskId,
        from: 'term_coord',
        retryOf: failed.dispatchId,
        reuseRetainedSession: true
      })
    ).rejects.toMatchObject<Failure>({ code: 'invalid_argument' })
    expect(server.db.getDispatchContext(failed.taskId)?.id).toBe(failed.dispatchId)
  })

  it('still refuses --terminal with --on', async () => {
    const failed = await failedOnServer()

    await expect(
      startOnHome(
        { task: failed.taskId, retryOf: failed.dispatchId, terminal: 'term_worker' },
        'req_terminal'
      )
    ).rejects.toMatchObject<Failure>({ code: 'invalid_argument' })
    expectNothingStarted(failed)
  })
})
