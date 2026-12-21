import { afterEach, describe, expect, it, vi } from 'vitest'
import { LARK_HANDLERS } from './lark'
import { LARK_COMMAND_SPECS } from '../specs/lark'

describe('orca lark CLI registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('registers orca lark specs without check and refuses cross-app refs before RPC', async () => {
    expect(LARK_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'lark find',
      'lark read',
      'lark post',
      'lark attach',
      'lark react',
      'lark edit',
      'lark delete'
    ])
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    await expect(
      LARK_HANDLERS['lark post']({
        flags: new Map([
          ['ref', 'slack:T1:C1'],
          ['text', 'wrong app']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is accessed.
        client: { call } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(call).not.toHaveBeenCalled()
  })
})
