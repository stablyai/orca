import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RpcRequest } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { createOrchestrationRpcHarness } from '../../methods/orchestration/rpc-test-harness'

import { ORCHESTRATION_WORKER_START_METHODS } from '../../methods/orchestration/worker/worker-start-method'
import * as worker from '../../methods/orchestration/worker/start/local-worker-start'

const harness = createOrchestrationRpcHarness()
afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

it('replays only the original paired worker claim, without claiming or reopening another Run', async () => {
  const { runtime, db } = harness.setup(false)
  const taskId = 'task_0123456789ab'
  vi.spyOn(worker, 'startLocalWorker').mockImplementation(async (args) => {
    const { task, dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 1,
      taskSpec: args.params.spec,
      adoptTaskId: args.params.adoptTaskId,
      taskRunId: args.bindRun().id,
      startOptions: {},
      mutationReceipt: args.orchestrationMutation
    })
    return { taskId: task.id, dispatchId: dispatch.id, state: 'starting' }
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_WORKER_START_METHODS })
  const peerRun = {
    runId: 'run_0123456789ab',
    conversationId: 'peerconv_0123456789ab',
    label: 'home'
  }
  const sender = {
    clientKind: 'runtime',
    pairedDeviceId: 'home-device',
    authenticatedCallerFingerprint: 'home'
  } as const
  const request: RpcRequest = {
    id: 'start',
    authToken: 'test',
    method: 'orchestration.workerStart',
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationRequestId: 'forwarded-start',
    orchestrationPeerRun: peerRun,
    params: { spec: 'Review', adoptTaskId: taskId, worktree: 'new-top-level' }
  }
  const first = await dispatcher.dispatch(request, sender)
  expect(first).toMatchObject({ ok: true, result: { taskId, mutation: { replayed: false } } })
  const original = first.ok ? first.result : null
  if (!original || typeof original !== 'object' || !('dispatchId' in original)) {
    throw new Error('expected original dispatch')
  }
  const dispatchId = original.dispatchId
  const replay = {
    ...request,
    orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
  }
  const recovered = await dispatcher.dispatch(replay, sender)
  expect(recovered).toMatchObject({
    ok: true,
    result: {
      taskId,
      dispatchId,
      mutation: { requestId: 'forwarded-start', replayed: true }
    }
  })
  expect(
    await dispatcher.dispatch(
      { ...replay, params: { spec: 'Different', adoptTaskId: taskId } },
      sender
    )
  ).toMatchObject({ ok: false, error: { code: 'request_mismatch' } })
  const other = { ...peerRun, conversationId: 'peerconv_abcdef012345' }
  expect(
    await dispatcher.dispatch({ ...replay, orchestrationPeerRun: other }, sender)
  ).toMatchObject({ ok: false, error: { code: 'retry_not_replayable' } })
  expect(db.getPeerRunForConversation(other.conversationId)).toBeUndefined()
  expect(db.db.prepare('SELECT count(*) AS n FROM worker_dispatches').get()).toEqual({ n: 1 })
})
