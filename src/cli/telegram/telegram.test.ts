import { afterEach, describe, expect, it, vi } from 'vitest'
import { TELEGRAM_HANDLERS } from './telegram'
import { TELEGRAM_COMMAND_SPECS } from '../specs/telegram'

describe('orca telegram CLI registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('registers find and post, allows bare find, and refuses cross-app refs before RPC', async () => {
    expect(TELEGRAM_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'telegram find',
      'telegram post'
    ])
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        ok: true,
        result: { matches: [{ ref: 'telegram:777001:5001', label: 'Maya (owner)' }] }
      }
    }))

    await TELEGRAM_HANDLERS['telegram find']({
      flags: new Map(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is accessed.
      client: { call } as never,
      cwd: process.cwd(),
      json: false
    })
    expect(call).toHaveBeenCalledWith(
      'connector.act',
      expect.objectContaining({
        sessionId: 'session-1',
        source: 'telegram',
        verb: 'find',
        args: {}
      }),
      expect.anything()
    )

    call.mockClear()
    await expect(
      TELEGRAM_HANDLERS['telegram post']({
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
