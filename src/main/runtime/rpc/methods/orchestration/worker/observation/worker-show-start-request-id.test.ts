import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { RpcDispatcher } from '../../../../dispatcher'
import { eraseRpcMethods, type RpcRequest } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  createWorkerReleaseFixture,
  workerIncarnation
} from '../release/worker-release.test-fixture'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected object result, got ${typeof value}`)
  }
  return Object.fromEntries(Object.entries(value))
}

function expectArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected array, got ${typeof value}`)
  }
  return value
}

function expectString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string, got ${typeof value}`)
  }
  return value
}

function setupDispatcherFixture() {
  const fixture = createWorkerReleaseFixture()
  cleanups.push(() => fixture.db.close())
  const dispatcher = new RpcDispatcher({
    runtime: fixture.runtime,
    methods: eraseRpcMethods(ORCHESTRATION_METHODS)
  })
  const dispatch = async (
    method: string,
    params: Record<string, unknown>,
    orchestrationRequestId?: string
  ): Promise<Record<string, unknown>> => {
    const request: RpcRequest = {
      id: `rpc_${method}_${Math.random().toString(16).slice(2)}`,
      authToken: 'test-token',
      method,
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      ...(orchestrationRequestId ? { orchestrationRequestId } : {})
    }
    const response = await dispatcher.dispatch(request)
    if (!response.ok) {
      throw new Error(`RPC ${method} failed: ${response.error.code}: ${response.error.message}`)
    }
    return expectRecord(response.result)
  }
  return { ...fixture, dispatch }
}

describe('worker-show exposes worker-start request ID after start_unknown (#35691)', () => {
  it('durably exposes the worker-start request ID in worker-show effects and joins to request-show without duplicating prompt secrets', async () => {
    const { db, runtime, activeRunId, dispatch } = setupDispatcherFixture()
    const requestId = 'req_worker_start_unobserved_1'
    const secretSpec = 'Inspect SECRET_PROMPT_BODY_DO_NOT_LEAK_XYZ and report back'

    vi.spyOn(runtime, 'reportUnconfirmedWorkerStart').mockResolvedValue(undefined)
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_worker',
      accepted: true,
      bytesWritten: 42,
      prompt: {
        requestId,
        stages: ['input_accepted'],
        provider: 'claude',
        observation: 'supported',
        processIncarnation: workerIncarnation,
        generation: 1,
        baselineWorkingSequence: 0
      }
    })
    vi.spyOn(runtime, 'observeTerminalAgentPrompt').mockResolvedValue({
      requestId,
      stages: ['input_accepted'],
      provider: 'claude',
      observation: 'supported',
      processIncarnation: workerIncarnation,
      generation: 1,
      baselineWorkingSequence: 0
    })

    const task = db.createTask({ spec: secretSpec, runId: activeRunId })
    const startResult = await dispatch(
      'orchestration.workerStart',
      {
        task: task.id,
        from: 'term_coord',
        agent: 'claude'
      },
      requestId
    )
    const dispatchId = expectString(startResult.dispatchId)

    expect(startResult.state).toBe('outcome_unknown')
    expect(startResult.stage).toBe('turn_start_unobserved')
    expect(expectRecord(startResult.mutation).requestId).toBe(requestId)

    // Caller loses the workerStart response and recovers via worker-show -> request-show.
    const shown = await dispatch('orchestration.workerShow', { dispatch: dispatchId })
    const shownWorker = expectRecord(shown.worker)
    const shownEffects = expectArray(shownWorker.effects).map(expectRecord)

    expect(shownWorker.state).toBe('start_unknown')
    expect(shownWorker.requestId).toBe(requestId)
    const dispatchInputs = shownEffects.filter((effect) => effect.kind === 'dispatch_input')
    expect(dispatchInputs.length).toBeGreaterThanOrEqual(2)
    expect(dispatchInputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'dispatch_input',
          role: 'agent',
          id: 'term_worker',
          state: 'accepted',
          requestId
        }),
        expect.objectContaining({
          kind: 'dispatch_input',
          role: 'agent',
          id: 'term_worker',
          state: 'turn_unobserved',
          requestId
        })
      ])
    )
    // Only the request ID is stored in effects; prompt text and secrets must never be duplicated.
    expect(JSON.stringify(shownEffects)).not.toContain('SECRET_PROMPT_BODY_DO_NOT_LEAK_XYZ')

    // Joining the request ID from worker-show to request-show returns the same completed mutation receipt.
    const joinedRequestId = expectString(shownWorker.requestId)
    const receipt = await dispatch('orchestration.requestShow', { request: joinedRequestId })

    expect(receipt).toMatchObject({
      requestId,
      state: 'completed',
      method: 'orchestration.workerStart',
      receipt: {
        dispatchId,
        state: 'outcome_unknown',
        mutation: { requestId }
      }
    })

    // Repeated worker-show and request-show reads neither resend the prompt nor settle start_unknown.
    expect(runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('start_unknown')

    // Correlated worker_done settles start_unknown and preserves the request ID in worker-show.
    const settled = await dispatch(
      'orchestration.send',
      {
        from: 'term_worker',
        to: 'term_coord',
        type: 'worker_done',
        subject: 'done',
        body: 'Finished',
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId,
          outcome: 'succeeded'
        })
      },
      'req_worker_done_1'
    )
    expect(settled.lifecycle).toMatchObject({ action: 'completed' })

    const shownAfterDone = await dispatch('orchestration.workerShow', { dispatch: dispatchId })
    const shownWorkerAfterDone = expectRecord(shownAfterDone.worker)
    expect(shownWorkerAfterDone.state).toBe('succeeded')
    expect(shownWorkerAfterDone.requestId).toBe(requestId)
  })

  it('exposes the worker-start request ID when start_unknown is reached via restart-cut before dispatch_input', async () => {
    const { db, runtime, activeRunId, dispatch } = setupDispatcherFixture()
    const requestId = 'req_worker_start_restart_cut_1'
    const task = db.createTask({ spec: 'Restart-cut task', runId: activeRunId })
    let releasePrompt: (() => void) | undefined
    let promptEntered: (() => void) | undefined
    const promptEnteredPromise = new Promise<void>((resolve) => {
      promptEntered = resolve
    })
    const promptHold = new Promise<never>((_resolve, reject) => {
      releasePrompt = () => reject(new Error('test cleanup'))
    })
    cleanups.push(() => {
      releasePrompt?.()
    })
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(() => {
      promptEntered?.()
      return promptHold
    })

    // Start real orchestration.workerStart so production code writes startOptions.requestId and
    // the pending mutation receipt, then simulate a runtime restart before dispatch_input settles.
    const inFlightStart = dispatch(
      'orchestration.workerStart',
      {
        task: task.id,
        from: 'term_coord',
        agent: 'claude'
      },
      requestId
    ).catch(() => undefined)
    await promptEnteredPromise

    const startingDispatch = expectRecord(
      db.db.prepare('SELECT id FROM dispatch_contexts WHERE task_id = ?').get(task.id)
    )
    const dispatchId = expectString(startingDispatch.id)
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('starting')

    vi.spyOn(runtime, 'getRuntimeId').mockReturnValue('new_runtime_epoch')

    const shown = await dispatch('orchestration.workerShow', { dispatch: dispatchId })
    const shownWorker = expectRecord(shown.worker)

    expect(shownWorker.state).toBe('start_unknown')
    expect(shownWorker.requestId).toBe(requestId)

    const receipt = await dispatch('orchestration.requestShow', {
      request: expectString(shownWorker.requestId)
    })
    expect(receipt).toMatchObject({
      requestId,
      state: 'pending',
      method: 'orchestration.workerStart'
    })

    releasePrompt?.()
    await inFlightStart
  })

  it('records requestId on dispatch_input when delivery throws operation_unknown', async () => {
    const { db, runtime, activeRunId, dispatch } = setupDispatcherFixture()
    const requestId = 'req_worker_start_delivery_unknown_1'
    vi.spyOn(runtime, 'reportUnconfirmedWorkerStart').mockResolvedValue(undefined)
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockRejectedValue(
      new OrchestrationError('operation_unknown', 'Write outcome could not be confirmed.')
    )

    const task = db.createTask({ spec: 'Delivery unknown task', runId: activeRunId })
    const startResult = await dispatch(
      'orchestration.workerStart',
      {
        task: task.id,
        from: 'term_coord',
        agent: 'claude'
      },
      requestId
    )
    const dispatchId = expectString(startResult.dispatchId)

    expect(startResult.state).toBe('outcome_unknown')
    expect(startResult.stage).toBe('dispatch_input')

    const shown = await dispatch('orchestration.workerShow', { dispatch: dispatchId })
    const shownWorker = expectRecord(shown.worker)

    expect(shownWorker.state).toBe('start_unknown')
    expect(shownWorker.requestId).toBe(requestId)
    expect(shownWorker.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'dispatch_input',
          role: 'agent',
          id: 'term_worker',
          state: 'outcome_unknown',
          requestId
        })
      ])
    )

    const receipt = await dispatch('orchestration.requestShow', {
      request: expectString(shownWorker.requestId)
    })
    expect(receipt).toMatchObject({
      requestId,
      state: 'completed',
      method: 'orchestration.workerStart'
    })
  })
})
