import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import {
  ORCHESTRATION_WORKER_START_METHODS,
  startWorker
} from '../../../rpc/methods/orchestration/worker/worker-start-method'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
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
