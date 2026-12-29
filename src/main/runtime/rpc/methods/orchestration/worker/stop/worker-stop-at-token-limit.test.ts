import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepPaneOpen } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import {
  createWorkerReleaseFixture,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'
import {
  ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { eraseRpcMethods, isStreamingMethod } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { stopWorkerAndHelpers, stopWorkerAtTokenLimit } from '../worker-stop'

let fixture: WorkerReleaseFixture
beforeEach(() => {
  fixture = createWorkerReleaseFixture()
})
afterEach(() => {
  fixture.db.close()
  vi.restoreAllMocks()
})

const stateOf = (dispatchId: string) =>
  fixture.db.workerDispatches.getWorkerDispatch(dispatchId)?.state

it('stops a worker the user keeps open, which worker-stop refuses', async () => {
  const { dispatchId } = await fixture.startWorker()
  keepPaneOpen(fixture.db, workerPaneKey)
  await expect(
    fixture.call('orchestration.workerStop', { dispatch: dispatchId })
  ).rejects.toMatchObject({ code: 'terminal_kept_open' })
  await stopWorkerAtTokenLimit(fixture.runtime, dispatchId)
  expect(stateOf(dispatchId)).toBe('stopped')
})

it('does not hand a refused worker-stop to the limit stop that overlaps it', async () => {
  const { dispatchId } = await fixture.startWorker()
  keepPaneOpen(fixture.db, workerPaneKey)
  const [manual, limit] = await Promise.allSettled([
    stopWorkerAndHelpers(fixture.runtime, dispatchId, undefined),
    stopWorkerAtTokenLimit(fixture.runtime, dispatchId)
  ])
  expect(manual).toMatchObject({ status: 'rejected', reason: { code: 'terminal_kept_open' } })
  expect(limit).toMatchObject({ status: 'fulfilled', value: { state: 'stopped' } })
})

/** A worker with a token limit whose helper is `helperId`. */
function startLimitedWorker(helperId: string): string {
  const { db, runtime } = fixture
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 4,
    taskSpec: 'limited',
    taskRunId: fixture.activeRunId,
    startOptions: {},
    runtimeEpoch: runtime.parts.host.getRuntimeId()
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
    .run(dispatch.id, helperId)
  return dispatch.id
}

it('stops a helper on a paired server, trying again under a new request after no answer', async () => {
  const { db, runtime } = fixture
  const { dispatch: helper } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 4,
    taskSpec: 'remote helper',
    taskRunId: fixture.activeRunId,
    startOptions: { agent: 'codex' },
    federation: {
      environmentId: 'env_server',
      environmentName: 'server',
      peerFingerprint: 'fp_server',
      protocolVersion: 1
    }
  })
  db.workerDispatches.markWorkerDispatchReady(helper.id)
  vi.spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
    environmentId: 'env_server',
    name: 'server',
    peerFingerprint: 'fp_server'
  })
  const requests: (string | undefined)[] = []
  vi.spyOn(runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
    async (_server, method, params, _timeoutMs, envelope) => {
      if (method === 'status.get') {
        return {
          capabilities: [
            ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY,
            ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY
          ]
        }
      }
      if (method === 'orchestration.federationShow') {
        return { keptOpen: false }
      }
      expect(method).toBe('orchestration.federationStop')
      expect(params).toEqual({ dispatchId: helper.id, retryUnproven: true })
      requests.push(envelope?.orchestrationRequestId)
      if (requests.length === 1) {
        throw new Error('no answer')
      }
      return { state: 'stopped', alreadySettled: false, processAction: 'closed_agent_terminal' }
    }
  )
  const limited = startLimitedWorker(helper.id)
  await stopWorkerAtTokenLimit(runtime, limited)
  expect(stateOf(helper.id)).toBe('stop_unknown')
  await stopWorkerAtTokenLimit(runtime, limited)
  expect(stateOf(helper.id)).toBe('stopped')
  expect(requests).toEqual([expect.any(String), expect.any(String)])
  expect(requests[0]).not.toBe(requests[1])
})

it('lets the home of a remote worker retry the helpers it left here', async () => {
  const { db, runtime } = fixture
  const helper = await fixture.startWorker()
  const remote = 'ctx_remote000001'
  db.remoteAttachments.createRemoteDispatchAttachment({
    dispatchId: remote,
    runId: 'run_remote',
    taskId: 'task_remote',
    homePeerFingerprint: 'home_peer',
    protocolVersion: 3,
    runtimeEpoch: runtime.parts.host.getRuntimeId(),
    mutationReceipt: {
      callerFingerprint: 'home_peer',
      requestId: 'attach_1',
      method: 'orchestration.federationAttach',
      payloadHash: 'hash'
    }
  })
  db.db
    .prepare("UPDATE remote_dispatch_attachments SET state = 'stopped' WHERE dispatch_id = ?")
    .run(remote)
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
    .run(remote, helper.dispatchId)
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    ({ name }) => name === 'orchestration.federationStop'
  )
  if (!method?.params || isStreamingMethod(method)) {
    throw new Error('federationStop is missing')
  }
  const { params, handler } = method
  const stop = (extra: object) =>
    handler(params.parse({ dispatchId: remote, ...extra }), {
      runtime,
      authenticatedCallerFingerprint: 'home_peer'
    })
  vi.mocked(runtime.parts.tabClose.closeTerminal).mockResolvedValueOnce({
    handle: 'term_worker',
    tabId: 'tab-worker',
    ptyKilled: false
  })
  await stop({})
  expect(stateOf(helper.dispatchId)).toBe('stop_unknown')
  await stop({ retryUnproven: true })
  expect(stateOf(helper.dispatchId)).toBe('stopped')
})

it('tries a helper again when its earlier stop was not proven', async () => {
  const { runtime } = fixture
  const helper = await fixture.startWorker()
  const limited = startLimitedWorker(helper.dispatchId)
  vi.mocked(runtime.parts.tabClose.closeTerminal).mockResolvedValueOnce({
    handle: 'term_worker',
    tabId: 'tab-worker',
    ptyKilled: false
  })
  await stopWorkerAtTokenLimit(runtime, limited)
  expect(stateOf(helper.dispatchId)).toBe('stop_unknown')
  await stopWorkerAtTokenLimit(runtime, limited)
  expect(stateOf(helper.dispatchId)).toBe('stopped')
})
