import { expect, it, vi } from 'vitest'
import { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

const runWorkerStart = ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']!

function refusingClient(calls: string[]): RuntimeClient {
  const client = new RuntimeClient('/nonexistent')
  vi.spyOn(client, 'call').mockImplementation(async (method) => {
    calls.push(method)
    throw new Error(`unexpected runtime call: ${method}`)
  })
  return client
}

it('rejects --same-session values and excluded flags in the CLI handler before any runtime call (C1-6, C1-7)', async () => {
  const invalidCases: [string, string | boolean][][] = [
    [
      ['same-session', 'false'],
      ['on', 'server'],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1']
    ],
    [
      ['same-session', true],
      ['on', 'server'],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1'],
      ['worktree', 'current']
    ],
    [
      ['same-session', true],
      ['on', 'server'],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1'],
      ['worktree', 'new-child']
    ],
    [
      ['same-session', true],
      ['on', 'server'],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1'],
      ['agent', 'codex']
    ],
    [
      ['same-session', true],
      ['on', 'server'],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1'],
      ['item', '1']
    ],
    [
      ['same-session', true],
      ['task', 'task_1'],
      ['retry-of', 'ctx_1']
    ]
  ]

  for (const entries of invalidCases) {
    const calls: string[] = []
    await expect(
      runWorkerStart({
        flags: new Map<string, string | boolean>(entries),
        client: refusingClient(calls),
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(calls).toEqual([])
  }
})

it('enforces --same-session schema exclusions in WorkerStartParams (C1-6)', () => {
  const base = {
    from: 'term_coord',
    on: 'server',
    task: 'task_1',
    retryOf: 'ctx_1',
    reuseRetainedSession: true as const
  }
  expect(WorkerStartParams.safeParse(base).success).toBe(true)
  expect(WorkerStartParams.safeParse({ ...base, retryOf: undefined }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, terminal: 'term_worker' }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, agent: 'codex' }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, model: 'gpt-5' }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, worktree: 'current' }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, worktree: 'new-top-level' }).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, repo: 'id:repo' }).success).toBe(false)
})
