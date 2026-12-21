import { beforeEach, describe, expect, it, vi } from 'vitest'

const { postConnectorAction } = vi.hoisted(() => ({ postConnectorAction: vi.fn() }))
let sessionBot: { id: string; name: string } | null = { id: 'bot-1', name: 'Scout' }
let tidyUp = false
let lookAround = false
let wakingTarget: {
  key: { source: string; externalId: string }
  place?: string
  turnId?: number
} | null = null

vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: () => sessionBot
}))
vi.mock('../../../bots/bot-turn-for', () => ({ botTurnFor: async () => 'owner' }))
vi.mock('../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))

import { CONNECTOR_ACT_METHOD } from './connector-act'

function makeContext(options?: { features?: string[] | null; cloudStatus?: string }) {
  const cloud =
    options?.features === null
      ? null
      : {
          cloudFeatures: () => new Set(options?.features ?? ['actions']),
          status: () => options?.cloudStatus ?? 'ready',
          isIdle: () => false
        }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these runtime members.
  return {
    runtime: {
      bots: { enabled: () => true },
      lookAround: {
        botOfTidyUp: () => (tidyUp ? 'bot-1' : null),
        botOfLook: () => (lookAround ? 'bot-1' : null)
      },
      getConnectorCloud: () => cloud,
      getExternalConversationSeam: () => ({ replyTarget: () => wakingTarget }),
      getOrchestrationDb: () => ({ getBotRequest: () => undefined })
    }
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

beforeEach(() => {
  sessionBot = { id: 'bot-1', name: 'Scout' }
  tidyUp = false
  lookAround = false
  wakingTarget = null
  postConnectorAction.mockReset()
  postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
})

describe('connector.act scoped routing', () => {
  it.each([
    ['lark:cli_1:oc_1', 'Feishu / Lark'],
    ['discord:123:456', 'Discord'],
    ['telegram:8192:-1001', 'Telegram'],
    ['imessage:gen_1:owner', 'iMessage'],
    ['https://discord.com/channels/123/456', 'Discord'],
    ['https://acme.feishu.cn/docx/abc', 'Feishu / Lark']
  ])('refuses wrong-app ref %s on scoped Slack call with Nothing sent', async (ref, expected) => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'slack', verb: 'post', ref, args: { text: 'hi' } },
        makeContext({ features: ['actions', 'actions.source'] })
      )
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringMatching(new RegExp(`(?=.*${expected})(?=.*Nothing sent\\.)`))
    })
    expect(postConnectorAction).not.toHaveBeenCalled()
  })

  it('refuses non-chat refs like Linear with invalid_argument before calling cloud', async () => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'slack', verb: 'read', ref: 'linear:org:ENG-1', args: {} },
        makeContext({ features: ['actions', 'actions.source'] })
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('orca linear')
    })
    expect(postConnectorAction).not.toHaveBeenCalled()
  })

  it('refuses explicit cross-app --workspace on scoped Slack find, while allowing bare names like ACME-1', async () => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: 's1',
          source: 'slack',
          verb: 'find',
          ref: '#ops',
          args: { workspace: 'lark:cli_1:workspace' }
        },
        makeContext({ features: ['actions', 'actions.source'] })
      )
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(postConnectorAction).not.toHaveBeenCalled()

    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'slack',
        verb: 'find',
        ref: '@ada',
        args: { workspace: 'ACME-1' }
      },
      makeContext({ features: ['actions', 'actions.source'] })
    )
    expect(postConnectorAction).toHaveBeenCalledTimes(1)
  })

  it('forwards source to cloud only when actions.source is advertised and strips mismatched find matches', async () => {
    postConnectorAction.mockResolvedValueOnce({
      ok: true,
      value: {
        ok: true,
        result: {
          matches: [
            { ref: 'slack:T1:C1', label: '#ops' },
            { ref: 'discord:G1:C2', label: '#ops' }
          ]
        }
      }
    })
    const legacy = await CONNECTOR_ACT_METHOD.handler(
      { sessionId: 's1', source: 'slack', verb: 'find', ref: '#ops', args: {} },
      makeContext({ features: ['actions'] })
    )
    expect(postConnectorAction.mock.calls[0]?.[1]).not.toHaveProperty('source')
    expect(legacy).toEqual({
      ok: true,
      result: { matches: [{ ref: 'slack:T1:C1', label: '#ops' }] }
    })

    await CONNECTOR_ACT_METHOD.handler(
      { sessionId: 's1', source: 'slack', verb: 'find', ref: '#ops', args: {} },
      makeContext({ features: ['actions', 'actions.source'] })
    )
    expect(postConnectorAction.mock.calls[1]?.[1]).toMatchObject({ source: 'slack' })
  })

  it('never refuses after a send when an older cloud without actions.source already posted a bare name', async () => {
    postConnectorAction.mockResolvedValueOnce({
      ok: true,
      value: {
        ok: true,
        result: { target: { ref: 'discord:G1:C2', label: '#ops' } }
      }
    })
    const result = await CONNECTOR_ACT_METHOD.handler(
      { sessionId: 's1', source: 'slack', verb: 'post', ref: '#ops', args: { text: 'hi' } },
      makeContext({ features: ['actions'] })
    )
    expect(postConnectorAction.mock.calls[0]?.[1]).not.toHaveProperty('source')
    expect(result).toEqual({
      ok: true,
      result: { target: { ref: 'discord:G1:C2', label: '#ops' } }
    })
  })

  it('uses explicit source rather than ref heuristic when selecting Slack local-path redaction', async () => {
    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'discord',
        verb: 'post',
        ref: '#ops',
        args: { text: 'See /Users/ada/report.txt' }
      },
      makeContext({ features: ['actions', 'actions.source'] })
    )
    expect(postConnectorAction.mock.calls[0]?.[1]).toMatchObject({
      source: 'discord',
      args: { text: 'See /Users/ada/report.txt' }
    })

    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'slack',
        verb: 'post',
        ref: 'ops',
        args: { text: 'See /Users/ada/report.txt' }
      },
      makeContext({ features: ['actions', 'actions.source'] })
    )
    expect(postConnectorAction.mock.calls[1]?.[1]).toMatchObject({
      source: 'slack',
      args: { text: 'See report.txt' }
    })
  })

  it('fails closed for non-Slack cloud chat apps when cloud lacks actions.source', async () => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'discord', verb: 'post', ref: '#ops', args: { text: 'hi' } },
        makeContext({ features: ['actions'] })
      )
    ).rejects.toMatchObject({
      code: 'cloud_lacks_actions',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(postConnectorAction).not.toHaveBeenCalled()
  })
})
