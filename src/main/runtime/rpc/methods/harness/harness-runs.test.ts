import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarnessExampleFlow } from '../../../../../shared/harness/harness-example-flow'
import type { HarnessRun } from '../../../../../shared/harness/harness-run-types'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../../core'
import { HARNESS_RUN_METHODS } from './harness-runs'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  answer: vi.fn(),
  stop: vi.fn()
}))

vi.mock('../../../../harness/harness-run-registry', () => ({
  getHarnessRunService: () => mocks
}))

const flow = createHarnessExampleFlow(0)

const context: RpcContext = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run methods never read the runtime.
  runtime: {} as unknown as RpcContext['runtime'],
  caller: { kind: 'local-cli' }
}

function call(name: string, params: Record<string, unknown>): Promise<unknown> {
  const method = eraseRpcMethods(HARNESS_RUN_METHODS).find(
    (entry): entry is RpcMethod & { handler: RpcMethod['handler'] } =>
      entry.name === name && !('stream' in entry)
  )!
  return Promise.resolve(method.handler(params, context))
}

function runOf(pending: HarnessRun['pending'] = []): HarnessRun {
  return {
    id: 'run-1',
    mode: 'orchestrated',
    chatSessionId: null,
    chatTasks: [],
    flowId: flow.id,
    flowName: flow.name,
    flow,
    worktreeId: 'repo::/work/ticket',
    status: pending.length > 0 ? 'waiting' : 'running',
    vars: {},
    steps: [],
    pending,
    error: null,
    createdAt: 0,
    updatedAt: 0
  }
}

const decision: HarnessRun['pending'][number] = {
  id: 'decision-1',
  stepId: 'step-1',
  nodeId: 'node-1',
  title: 'Review',
  reason: 'human',
  prompt: 'Ship it?',
  context: [],
  choices: ['Approve', 'Reject'],
  fields: [],
  createdAt: 0
}

describe('harness.runs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists the service runs', async () => {
    mocks.list.mockResolvedValue([{ id: 'run-1' }])
    await expect(call('harness.runs.list', {})).resolves.toEqual([{ id: 'run-1' }])
  })

  it('refuses an unknown run', async () => {
    mocks.get.mockResolvedValue(null)
    await expect(call('harness.runs.get', { runId: 'gone' })).rejects.toThrow(
      'harness_run_not_found'
    )
  })

  it('answers a pending decision with the person’s choice', async () => {
    mocks.get.mockResolvedValue(runOf([decision]))
    await call('harness.runs.answer', {
      runId: 'run-1',
      decisionId: 'decision-1',
      choice: 'Approve'
    })
    expect(mocks.answer).toHaveBeenCalledWith('run-1', {
      decisionId: 'decision-1',
      choice: 'Approve',
      text: '',
      fields: {}
    })
  })

  it('refuses an answer to a decision that is no longer pending', async () => {
    mocks.get.mockResolvedValue(runOf())
    await expect(
      call('harness.runs.answer', { runId: 'run-1', decisionId: 'decision-1' })
    ).rejects.toThrow('harness_unknown_decision')
    expect(mocks.answer).not.toHaveBeenCalled()
  })

  it('stops a known run', async () => {
    mocks.get.mockResolvedValue(runOf())
    await expect(call('harness.runs.stop', { runId: 'run-1' })).resolves.toEqual({
      stopped: 'run-1'
    })
    expect(mocks.stop).toHaveBeenCalledWith('run-1')
  })
})
