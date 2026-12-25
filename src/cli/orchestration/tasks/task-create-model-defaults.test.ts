import { afterEach, expect, it, vi } from 'vitest'
import { dispatch } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

afterEach(() => vi.restoreAllMocks())

it('refuses task model defaults on an older runtime instead of silently dropping them', async () => {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockImplementation(async (method: string) => {
    if (method === 'status.get') {
      return {
        id: 'req_status',
        ok: true,
        result: { capabilities: [] },
        _meta: { runtimeId: 'rt_old' }
      }
    }
    throw new Error(`unexpected ${method}`)
  })
  await expect(
    dispatch(['orchestration', 'task-create'], {
      flags: new Map([
        ['spec', 'Plan the implementation'],
        ['model', 'gpt-6.1-sol'],
        ['effort', 'high']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
})
