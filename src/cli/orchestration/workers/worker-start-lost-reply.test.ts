import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { attachMutationRecovery } from '../../runtime/connection/client-error-recovery'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** An Orca that takes a start, closes the connection, and then answers or stays gone. */
function startAgainst(afterwards: 'answers' | 'stays gone') {
  const workers = new Map<string, string>()
  const call = async (method: string, _params?: unknown, options?: RuntimeCallOptions) => {
    if (method !== 'orchestration.workerStart') {
      throw new RuntimeClientError('method_not_found', method)
    }
    if (workers.size > 0 && afterwards === 'stays gone') {
      throw new RuntimeClientError('runtime_unavailable', 'Orca is not running.', {
        requestSent: false
      })
    }
    const requestId = options?.orchestrationRequestId ?? randomUUID()
    const known = workers.get(requestId)
    if (!known) {
      workers.set(requestId, `ctx_${workers.size + 1}`)
      throw attachMutationRecovery(
        new RuntimeClientError('runtime_unavailable', 'Orca closed the connection.'),
        requestId
      )
    }
    return { result: { dispatchId: known, taskId: 'task_1', state: 'ready' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-start uses only the client's call here.
  const client = { call, isRemote: false, environmentSelector: null } as unknown as RuntimeClient
  const started = ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
    flags: new Map([
      ['spec', 'Fix the login page'],
      ['agent', 'codex'],
      ['from', 'term_fixture']
    ]),
    client,
    cwd: '/',
    json: true
  })
  return { workers, started }
}

it('asks again under the same request ID when Orca closes the connection before answering', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const { workers, started } = startAgainst('answers')
  await started

  expect([...workers.values()]).toEqual(['ctx_1'])
  expect(JSON.parse(output.mock.calls[0]?.[0])).toMatchObject({
    result: { dispatchId: 'ctx_1' }
  })
})

it('keeps the request ID of a sent start when Orca stays gone', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { workers, started } = startAgainst('stays gone')
  const failed = started.catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(60_000)

  expect(await failed).toMatchObject({
    data: { recovery: { disposition: 'outcome_unknown' } }
  })
  expect(await failed).toHaveProperty('data.orchestrationRequestId', [...workers.keys()][0])
})
