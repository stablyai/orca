import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { createRootDispatch } from '../db/root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import { importRemoteOwnedItem } from '../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../db/remote-owned/remote-run-links'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../rpc/core'
import { ORCHESTRATION_WORKER_TRANSFER_METHODS } from '../../rpc/methods/orchestration/worker-transfer-methods'
import { routeRemoteOwnedCall } from '../federation/remote-owned/remote-owned-route'
import { queueTransferHome, runTransferHomeRequest } from './worker-transfer-home-request'

const shareWorkerCommits = vi.fn()
vi.mock('./worker-transfer-commands', () => ({
  shareWorkerCommits: (...args: unknown[]) => shareWorkerCommits(...args),
  sendWorkerFiles: vi.fn()
}))

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_test',
  name: 'test-server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
  shareWorkerCommits.mockReset()
})

/** A coordinator ("home") with one worker it placed on a paired server, and that server's side of the Run. */
function placedWorker() {
  const home = new OrchestrationDb(':memory:')
  const server = new OrchestrationDb(':memory:')
  open.push(home, server)
  const runId = home.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  }).id
  const link = openRemoteRunLink(home, runId, SERVER)
  reserveRemotePlacement(home, {
    link,
    taskId: TASK,
    requestKey: 'key',
    create: { spec: 'work' },
    creator: { kind: 'system' }
  })
  const peerRunId = server.peerRuns.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId, conversationId: link.conversation_id, label: 'home' }
  }).run_id
  server.tasks.createTask({ id: TASK, spec: 'work', runId: peerRunId })
  const dispatchId = createRootDispatch(server, TASK, 'term_worker').id
  recordRemoteStart(home, {
    conversationId: link.conversation_id,
    taskId: TASK,
    dispatchId,
    requestKey: 'key',
    peerRunId
  })
  return { home, server, link, dispatchId }
}

function queuedHome(server: OrchestrationDb, conversationId: string) {
  return server.db
    .prepare(
      `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
    )
    .all(conversationId)
    .map((row) => ({
      sequence: Number(row.sequence),
      messageId: String(row.messageId),
      kind: String(row.kind),
      payload: String(row.payload),
      conversationId
    }))
}

function forgeSource<T extends { payload: string }>(item: T, dispatch: string): T {
  const mail = JSON.parse(item.payload)
  const carried = JSON.parse(mail.message.payload)
  carried.orcaWorkerTransfer.dispatch = dispatch
  mail.message.payload = JSON.stringify(carried)
  return { ...item, payload: JSON.stringify(mail) }
}

describe('a transfer whose source worker runs on a paired server', () => {
  it('stays on the coordinator instead of going to the worker’s host', async () => {
    const { home, dispatchId } = placedWorker()
    const callServer = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only these members before deciding where a call runs.
    const runtime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => home,
          resolveOrchestrationWorkerServer: vi.fn().mockResolvedValue(SERVER),
          callOrchestrationWorkerServer: callServer
        }
      }
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner's local CLI, as the route sees it.
    const ctx = { runtime } as unknown as RpcContext
    const methods = eraseRpcMethods(ORCHESTRATION_WORKER_TRANSFER_METHODS)
    for (const [name, params] of [
      ['orchestration.workerShare', { dispatch: dispatchId, to: 'host:local' }],
      ['orchestration.workerSendFiles', { dispatch: dispatchId, to: 'host:local', paths: ['a'] }],
      ['orchestration.workerTransferList', { dispatch: dispatchId }]
    ] as const) {
      const method = methods.find((m) => m.name === name)!
      const routed = await routeRemoteOwnedCall(
        runtime,
        method,
        { id: name, authToken: '', method: name, params },
        params,
        ctx
      )
      expect(routed).toEqual({ handled: false })
    }
    expect(callServer).not.toHaveBeenCalled()
  })

  it('run from that worker, goes home in the Run queue and is run by the coordinator, once', async () => {
    const { home, server, link, dispatchId } = placedWorker()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queue reads only the database.
    const serverRuntime = {
      parts: { orchestration: { getOrchestrationDb: () => server } }
    } as unknown as OrcaRuntimeService
    const queued = queueTransferHome(
      serverRuntime,
      { orchestrationCaller: undefined },
      { kind: 'share', dispatch: dispatchId, to: 'dispatch:ctx_reviewer', includeUncommitted: true }
    )
    expect(queued).toMatchObject({ queued: true, dispatch: dispatchId })
    // Never a link to some other host: only this Orca or a worker of the Run.
    expect(() =>
      queueTransferHome(
        serverRuntime,
        { orchestrationCaller: undefined },
        { kind: 'share', dispatch: dispatchId, to: 'host:other-server' }
      )
    ).toThrow(/sends to host:local or a worker of its Run/)

    shareWorkerCommits.mockResolvedValue({ id: 't1' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these members around the mocked share.
    const homeRuntime = {
      parts: {
        mail: { notifyMessageArrived: vi.fn() },
        orchestration: { getOrchestrationDb: () => home }
      }
    } as unknown as OrcaRuntimeService
    const items = queuedHome(server, link.conversation_id)
    const runs: Promise<void>[] = []
    for (const item of [...items, ...items]) {
      const imported = importRemoteOwnedItem(home, remoteServerPin(SERVER), item)
      const run = imported ? runTransferHomeRequest(homeRuntime, home, item) : undefined
      if (run) {
        runs.push(run)
      }
    }
    await Promise.all(runs)

    expect(shareWorkerCommits).toHaveBeenCalledTimes(1)
    expect(shareWorkerCommits).toHaveBeenCalledWith(
      homeRuntime,
      { dispatch: dispatchId, to: 'dispatch:ctx_reviewer', includeUncommitted: true },
      { orchestrationCaller: undefined }
    )
  })

  it('is not run for a worker the server does not run for this Run', async () => {
    const { home, server, link, dispatchId } = placedWorker()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queue reads only the database.
    const serverRuntime = {
      parts: { orchestration: { getOrchestrationDb: () => server } }
    } as unknown as OrcaRuntimeService
    queueTransferHome(
      serverRuntime,
      { orchestrationCaller: undefined },
      { kind: 'share', dispatch: dispatchId, to: 'host:local' }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only the database here.
    const homeRuntime = {
      parts: { orchestration: { getOrchestrationDb: () => home } }
    } as unknown as OrcaRuntimeService
    for (const item of queuedHome(server, link.conversation_id)) {
      // The server names, as the source, a worker it does not run for this Run.
      const forged = item.kind === 'worker_mail' ? forgeSource(item, 'ctx_elsewhere') : item
      importRemoteOwnedItem(home, remoteServerPin(SERVER), forged)
      expect(runTransferHomeRequest(homeRuntime, home, forged)).toBeUndefined()
    }
    expect(shareWorkerCommits).not.toHaveBeenCalled()
  })
})
