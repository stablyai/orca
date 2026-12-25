import { afterEach, expect, it, vi } from 'vitest'
import { attachMutationRecovery } from '../../runtime/connection/client-error-recovery'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

const FIRST_ID = '11111111-1111-4111-8111-111111111111'

afterEach(() => vi.restoreAllMocks())

it('asks again under the same request ID when Orca closes the connection before answering', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const workers = new Map<string, string>()
  const call = async (method: string, _params?: unknown, options?: RuntimeCallOptions) => {
    if (method !== 'orchestration.workerStart') {
      throw new RuntimeClientError('method_not_found', method)
    }
    const requestId = options?.orchestrationRequestId ?? FIRST_ID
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

  await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
    flags: new Map([
      ['spec', 'Fix the login page'],
      ['agent', 'codex'],
      ['from', 'term_fixture']
    ]),
    client,
    cwd: '/',
    json: true
  })

  expect([...workers]).toEqual([[FIRST_ID, 'ctx_1']])
  expect(JSON.parse(output.mock.calls[0]?.[0])).toMatchObject({
    result: { dispatchId: 'ctx_1' }
  })
})
