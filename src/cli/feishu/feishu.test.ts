// `orca feishu post`: an explicitly blank recipient is refused, never turned into the owner's DM.
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { FEISHU_HANDLERS } from './feishu'

type Call = { method: string; params?: Record<string, unknown> }

const originalEnv = process.env.ORCA_AGENT_SESSION_ID

afterEach(() => {
  if (originalEnv === undefined) {
    delete process.env.ORCA_AGENT_SESSION_ID
  } else {
    process.env.ORCA_AGENT_SESSION_ID = originalEnv
  }
})

async function post(flags: [string, string][], session = 'sess-1') {
  process.env.ORCA_AGENT_SESSION_ID = session
  const calls: Call[] = []
  const handler = FEISHU_HANDLERS['feishu post']!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call, and reads flags/cwd/json.
  const context = {
    flags: new Map(flags),
    cwd: process.cwd(),
    json: false,
    client: {
      call: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params })
        return { result: { ok: true, appId: 'cli_a1b2c3d4e5f60001' } }
      }
    }
  } as unknown as Parameters<typeof handler>[0]
  const outcome = await handler(context).then(
    () => 'posted',
    (error: unknown) => (error instanceof RuntimeClientError ? `${error.code}` : String(error))
  )
  return { outcome, calls }
}

describe('the Feishu recipient flag', () => {
  it('refuses a recipient that is blank after trimming, and posts nothing', async () => {
    expect(
      await post([
        ['ref', '   '],
        ['text', 'hello']
      ])
    ).toEqual({
      outcome: 'invalid_argument',
      calls: []
    })
    expect(
      await post([
        ['ref', ''],
        ['text', 'hello']
      ])
    ).toEqual({
      outcome: 'invalid_argument',
      calls: []
    })
  })

  it('keeps @owner as the destination it was asked for', async () => {
    const { outcome, calls } = await post([
      ['ref', ' @owner '],
      ['text', 'hello']
    ])
    expect(outcome).toBe('posted')
    expect(calls).toEqual([
      {
        method: 'bots.lark.postOwner',
        params: expect.objectContaining({ callerSessionId: 'sess-1', text: 'hello', to: '@owner' })
      }
    ])
  })

  it('still requires a recipient at all', async () => {
    // No positional and no --ref: the flag parser refuses before any RPC.
    expect(await post([['text', 'hello']])).toEqual({
      outcome: 'invalid_argument',
      calls: []
    })
  })

  it('refuses outside a bot chat before touching the host', async () => {
    const { outcome, calls } = await post(
      [
        ['ref', '@owner'],
        ['text', 'hello']
      ],
      ''
    )
    expect(outcome).toBe('not_a_bot_session')
    expect(calls).toEqual([])
  })
})
