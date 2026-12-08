import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'

it.each([
  ['cursor', 'Missing value for --cursor'],
  ['source', 'Missing value for --source'],
  ['limit', 'Missing value for --limit.']
])('rejects an empty --%s before reading worker output', async (option, message) => {
  const client = new RuntimeClient('/mock/orca')
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    ok: true,
    id: 'mock-response',
    _meta: { runtimeId: 'mock-host' },
    result: { output: 'fixture output' }
  })
  const read = ORCHESTRATION_WORKER_OBSERVATION_HANDLERS['orchestration worker-read']
  const run = read({
    client,
    flags: new Map([
      ['dispatch', 'd'],
      [option, '']
    ]),
    cwd: '.',
    json: true
  })

  await expect(run).rejects.toMatchObject({
    code: 'invalid_argument',
    message
  })
  expect(call).not.toHaveBeenCalled()
})
