import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration send --delivery empty value', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fails instead of silently queuing when --delivery is passed with an empty value', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const methods: string[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method: string) => {
      methods.push(method)
      return {
        id: `req_${method}`,
        ok: true,
        result: { message: { id: 'msg_1' } },
        _meta: { runtimeId: 'rt_1' }
      }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(
      dispatchCliCommand(['orchestration', 'send'], {
        flags: new Map<string, string | boolean>([
          ['from', 'term_coord'],
          ['to', 'dispatch:ctx_1'],
          ['subject', 'Stop'],
          ['body', 'Do not push'],
          ['delivery', '']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --delivery'
    })
    expect(methods).not.toContain('orchestration.send')
  })
})
