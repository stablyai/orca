import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration send --for CLI handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['', '   '])(
    'rejects explicit empty --for (%j) before sending anything',
    async (value) => {
      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      const call = vi.spyOn(client, 'call')

      await expect(
        dispatchCliCommand(['orchestration', 'send'], {
          flags: new Map<string, string | boolean>([
            ['from', 'term_coord'],
            ['to', 'dispatch:ctx_1'],
            ['subject', 'Follow up'],
            ['for', value]
          ]),
          client,
          cwd: '/tmp',
          json: false
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: '--for needs a message id.'
      })
      expect(call).not.toHaveBeenCalled()
    }
  )

  it('omits forQuestion when --for is absent', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_send',
      ok: true,
      result: { message: { id: 'msg_1' } },
      _meta: { runtimeId: 'rt_1' }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Follow up']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]?.[0]).toBe('orchestration.send')
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty('forQuestion')
  })
})
