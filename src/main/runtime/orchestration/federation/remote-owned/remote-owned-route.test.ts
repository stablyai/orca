import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_MUTATION_REQUEST_METHODS } from '../../../rpc/methods/orchestration/runs/mutation-request-show'
import { ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  ORCHESTRATION_WORKER_START_METHODS,
  startWorker
} from '../../../rpc/methods/orchestration/worker/worker-start-method'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { remoteForwardKey } from './remote-forward-caller'
import { routeRemoteOwnedCall } from './remote-owned-route'

describe('worker-start --item --on', () => {
  let db: OrchestrationDb
  const resolveServer = vi.fn()
  const callServer = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only the stubbed members.
  const runtime = {
    getOrchestrationDb: () => db,
    resolveOrchestrationWorkerServer: resolveServer,
    callOrchestrationWorkerServer: callServer
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local CLI caller; the route and the refusal read only runtime and caller.
  const ctx = { runtime } as unknown as RpcContext
  const params = { from: 'term_bot', spec: 'work', on: 'Windows', origin: 'bot-item:1' }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    resolveServer.mockReset()
    callServer.mockReset()
  })
  afterEach(() => db.close())

  it('stays local without asking the paired server', async () => {
    const routed = await routeRemoteOwnedCall(
      runtime,
      eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!,
      { id: 'r1', authToken: '', method: 'orchestration.workerStart', params },
      params,
      ctx
    )

    expect(routed).toEqual({ handled: false })
    expect(resolveServer).not.toHaveBeenCalled()
    expect(callServer).not.toHaveBeenCalled()
  })

  it('is refused by the ordinary start', async () => {
    await expect(startWorker(WorkerStartParams.parse(params), ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining("--item can't be combined with --on")
    })
  })
})

describe('check --dispatch naming a worker a paired server owns', () => {
  it('stays local, so an older server never takes other mail for it', async () => {
    const db = new OrchestrationDb(':memory:')
    const server = {
      environmentId: 'env_g16',
      name: 'g16',
      peerFingerprint: 'fp_server',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const callServer = vi.fn().mockResolvedValue({ count: 1, messages: [] })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only the stubbed members.
    const runtime = {
      getOrchestrationDb: () => db,
      resolveOrchestrationWorkerServer: async () => server,
      callOrchestrationWorkerServer: callServer,
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home'
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local CLI caller; the route reads only runtime and caller.
    const ctx = { runtime } as unknown as RpcContext
    const runId = db.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, server)
    const start = { taskId: 'task_0123456789ab', requestKey: 'k' }
    reserveRemotePlacement(db, {
      ...start,
      link,
      create: { spec: 'w' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      ...start,
      conversationId: link.conversation_id,
      dispatchId: 'ctx_remote000001',
      peerRunId: 'run_peer'
    })
    const params = { terminal: 'term_coord', dispatch: 'ctx_remote000001' }

    const routed = await routeRemoteOwnedCall(
      runtime,
      eraseRpcMethods(ORCHESTRATION_CHECK_METHODS)[0]!,
      { id: 'r1', authToken: '', method: 'orchestration.check', params },
      params,
      ctx
    )

    expect(callServer).not.toHaveBeenCalled()
    expect(routed).toEqual({ handled: false })
    db.close()
  })
})

describe('request-show --on', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  const resolveServer = vi.fn()
  const callServer = vi.fn()
  const requestShowMethod = eraseRpcMethods(ORCHESTRATION_MUTATION_REQUEST_METHODS)[0]!

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    // Fresh runtime per test so the WeakMap-backed peer capability cache does not leak across cases.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only the stubbed members.
    runtime = {
      getOrchestrationDb: () => db,
      getTerminalPaneKey: () => null,
      resolveOrchestrationWorkerServer: resolveServer,
      callOrchestrationWorkerServer: callServer
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local CLI caller; the route reads only runtime and caller.
    ctx = { runtime } as unknown as RpcContext
    resolveServer.mockReset().mockResolvedValue({
      environmentId: 'env_win',
      name: 'Windows',
      peerFingerprint: 'fp_win',
      pairingRevision: 1
    })
    callServer.mockReset()
  })
  afterEach(() => db.close())

  it('stays local when this Orca holds the mutation receipt for an older paired server', async () => {
    const caller = db.getOrCreateLocalMutationCallerFingerprint()
    db.beginMutationReceipt({
      callerFingerprint: caller,
      requestId: 'req_legacy',
      method: 'orchestration.workerStart',
      payloadHash: 'hash_1'
    })

    const routed = await routeRemoteOwnedCall(
      runtime,
      requestShowMethod,
      {
        id: 'r1',
        authToken: '',
        method: 'orchestration.requestShow',
        params: { request: 'req_legacy', on: 'Windows' }
      },
      { request: 'req_legacy', on: 'Windows' },
      ctx
    )

    expect(routed).toEqual({ handled: false })
    expect(callServer).not.toHaveBeenCalled()
  })

  it('stays local when the paired server does not own placed workers', async () => {
    callServer.mockResolvedValueOnce({ runtimeId: 'older-server', capabilities: [] })

    const routed = await routeRemoteOwnedCall(
      runtime,
      requestShowMethod,
      {
        id: 'r2',
        authToken: '',
        method: 'orchestration.requestShow',
        params: { request: 'req_missing', on: 'Windows' }
      },
      { request: 'req_missing', on: 'Windows' },
      ctx
    )

    expect(routed).toEqual({ handled: false })
    expect(callServer).toHaveBeenCalledTimes(1)
    expect(callServer).toHaveBeenCalledWith(
      'env_win',
      'status.get',
      undefined,
      expect.any(Number),
      undefined,
      { expectedEnvironmentPairingRevision: 1 }
    )
  })

  it('forwards to a remote-owned paired server and translates the forwarded request id back', async () => {
    callServer.mockImplementation(
      async (_envId: string, method: string, params?: { request?: string }) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'modern-server',
            capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
          }
        }
        return {
          requestId: params?.request,
          method: 'orchestration.workerStart',
          state: 'completed',
          receipt: { dispatchId: 'dispatch:remote', taskId: 'task:remote', state: 'ready' }
        }
      }
    )

    const routed = await routeRemoteOwnedCall(
      runtime,
      requestShowMethod,
      {
        id: 'r3',
        authToken: '',
        method: 'orchestration.requestShow',
        params: { request: 'req_modern', on: 'Windows' }
      },
      { request: 'req_modern', on: 'Windows' },
      ctx
    )

    expect(routed).toMatchObject({
      handled: true,
      result: {
        requestId: 'req_modern',
        method: 'orchestration.workerStart',
        state: 'completed',
        receipt: { dispatchId: 'dispatch:remote', taskId: 'task:remote', state: 'ready' }
      }
    })
  })

  it('matches the pane-scoped start key when a local shell queries request-show --on for a --from worker-start', async () => {
    const paneKey = 'wt1:tab1:leaf1'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub maps term_coord to its pane key.
    runtime = {
      getOrchestrationDb: () => db,
      getTerminalPaneKey: (handle: string) => (handle === 'term_coord' ? paneKey : null),
      resolveOrchestrationWorkerServer: resolveServer,
      callOrchestrationWorkerServer: callServer
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local shell caller with no injected session or pane env.
    ctx = { runtime } as unknown as RpcContext

    const runId = db.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: paneKey
    }).id
    const link = openRemoteRunLink(db, runId, {
      environmentId: 'env_win',
      name: 'Windows',
      peerFingerprint: 'fp_win',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    })
    const startKey = remoteForwardKey(runtime, ctx, 'term_coord', 'req_from_shell')!.key
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_from_shell',
      requestKey: startKey,
      create: { spec: 'work' },
      creator: { kind: 'terminal', handle: 'term_coord', paneKey }
    })

    const peerReceipts = new Map<string, unknown>([
      [
        startKey,
        {
          requestId: startKey,
          method: 'orchestration.workerStart',
          state: 'completed',
          receipt: { dispatchId: 'dispatch:remote_from', taskId: 'task_from_shell', state: 'ready' }
        }
      ]
    ])
    callServer.mockImplementation(
      async (_envId: string, method: string, params?: { request?: string }) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'modern-server',
            capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
          }
        }
        return (
          peerReceipts.get(params?.request ?? '') ?? {
            requestId: params?.request,
            state: 'absent',
            interpretation: 'absent'
          }
        )
      }
    )

    const routed = await routeRemoteOwnedCall(
      runtime,
      requestShowMethod,
      {
        id: 'r4',
        authToken: '',
        method: 'orchestration.requestShow',
        params: { request: 'req_from_shell', on: 'Windows' }
      },
      { request: 'req_from_shell', on: 'Windows' },
      ctx
    )

    expect(routed).toMatchObject({
      handled: true,
      result: {
        requestId: 'req_from_shell',
        method: 'orchestration.workerStart',
        state: 'completed',
        receipt: { dispatchId: 'dispatch:remote_from', taskId: 'task_from_shell', state: 'ready' }
      }
    })

    // A different terminal pane must still stay within its own namespace and not see the other pane's receipt.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller context with a different pane env.
    const otherPaneCtx = {
      runtime,
      orchestrationCompatibilityEvidence: { paneKey: 'wt2:tab2:leaf2' }
    } as unknown as RpcContext
    const otherRouted = await routeRemoteOwnedCall(
      runtime,
      requestShowMethod,
      {
        id: 'r5',
        authToken: '',
        method: 'orchestration.requestShow',
        params: { request: 'req_from_shell', on: 'Windows' }
      },
      { request: 'req_from_shell', on: 'Windows' },
      otherPaneCtx
    )
    expect(otherRouted).toMatchObject({
      handled: true,
      result: {
        requestId: 'req_from_shell',
        state: 'absent'
      }
    })
  })
})
