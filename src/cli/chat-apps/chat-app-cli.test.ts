import { afterEach, describe, expect, it, vi } from 'vitest'
import { SLACK_COMMAND_SPECS } from '../specs/slack'
import { SLACK_HANDLERS, type callAct } from '../slack/slack'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('shared chat-app CLI engine', () => {
  it('composes Slack core verbs before Slack-only extras', () => {
    const verbs = SLACK_COMMAND_SPECS.map((spec) => spec.path.join(' '))
    expect(verbs).toEqual([
      'slack find',
      'slack check',
      'slack read',
      'slack post',
      'slack attach',
      'slack react',
      'slack edit',
      'slack delete',
      'slack pin',
      'slack canvas',
      'slack list',
      'slack scheduled'
    ])
  })

  it.each([
    'lark:cli_1:oc_1',
    'discord:123:456',
    'telegram:99:-1001',
    'imessage:gen_1:owner',
    'https://discord.com/channels/123/456'
  ])('refuses wrong-app ref %s on orca slack post with Nothing sent before RPC', async (ref) => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is used.
    const client = { call } as unknown as Parameters<typeof callAct>[0]

    await expect(
      SLACK_HANDLERS['slack post']({
        flags: new Map([
          ['ref', ref],
          ['text', 'hello']
        ]),
        client,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('sends source=slack on scoped Slack calls', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      ok: true,
      result: { ok: true, result: { target: { ref: 'slack:T1:C1', label: '#ops' } } }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is used.
    const client = { call } as unknown as Parameters<typeof callAct>[0]

    await SLACK_HANDLERS['slack post']({
      flags: new Map([
        ['ref', 'slack:T1:C1'],
        ['text', 'hello']
      ]),
      client,
      cwd: process.cwd(),
      json: false
    })
    expect(call).toHaveBeenCalledWith(
      'connector.act',
      expect.objectContaining({
        sessionId: 'session-1',
        source: 'slack',
        verb: 'post',
        ref: 'slack:T1:C1'
      }),
      expect.anything()
    )
  })
})
