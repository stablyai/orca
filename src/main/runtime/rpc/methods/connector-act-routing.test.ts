import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  registerLocalChatActions,
  type LocalChatActions
} from '../../../local-connectors/chat-actions'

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

const cleanups: (() => void)[] = []

beforeEach(() => {
  sessionBot = { id: 'bot-1', name: 'Scout' }
  tidyUp = false
  lookAround = false
  wakingTarget = null
  postConnectorAction.mockReset()
  postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
})

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

describe('connector.act scoped routing and dual delivery homes', () => {
  it.each([
    ['lark:cli_1:oc_1', 'Feishu / Lark'],
    ['discord:123:456', 'Discord'],
    ['telegram:8192:-1001', 'Telegram'],
    ['imessage:gen_1:owner', 'iMessage'],
    ['linear:org:ENG-1', 'Slack'],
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

  it('refuses cross-app --workspace on scoped Slack find', async () => {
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
  })

  it('forwards source to cloud only when actions.source is advertised and strips mismatched refs', async () => {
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

  it('routes local desktop connectors locally without Orca Cloud and keeps session/look-around/tidy-up/wake checks', async () => {
    const act = vi.fn<LocalChatActions['act']>(async () => ({
      ok: true,
      result: { target: { ref: 'lark:cli_1:oc_2', label: 'Ops' } }
    }))
    cleanups.push(
      registerLocalChatActions({
        source: 'lark',
        places: async () => [],
        capabilities: async () => null,
        matchesWakingTarget: (ref, target) =>
          target.key.externalId === 'cli_1:oc_1' && ref === 'lark:cli_1:oc_1',
        act
      })
    )

    // Works even with Orca Cloud signed out / absent.
    const ok = await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'lark',
        verb: 'post',
        ref: 'lark:cli_1:oc_2',
        args: { text: 'hello' }
      },
      makeContext({ features: null })
    )
    expect(ok).toEqual({ ok: true, result: { target: { ref: 'lark:cli_1:oc_2', label: 'Ops' } } })
    expect(postConnectorAction).not.toHaveBeenCalled()

    // Waking-thread guard refuses posting into the waking local chat.
    wakingTarget = { key: { source: 'lark', externalId: 'cli_1:oc_1' }, place: 'Ops' }
    const wakeRefused = await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'lark',
        verb: 'post',
        ref: 'lark:cli_1:oc_1',
        args: { text: 'dup' }
      },
      makeContext({ features: null })
    )
    expect(wakeRefused).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(act).toHaveBeenCalledTimes(1)

    // Look-around refuses writes on the local path, allows reads.
    lookAround = true
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: 's1',
          source: 'lark',
          verb: 'post',
          ref: 'lark:cli_1:oc_2',
          args: { text: 'nope' }
        },
        makeContext({ features: null })
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })
    await CONNECTOR_ACT_METHOD.handler(
      { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
      makeContext({ features: null })
    )
    expect(act).toHaveBeenCalledTimes(2)

    // Tidy-up refuses even reads on the local path.
    lookAround = false
    tidyUp = true
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
        makeContext({ features: null })
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })

    // Non-bot session is refused on the local path.
    tidyUp = false
    sessionBot = null
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
        makeContext({ features: null })
      )
    ).rejects.toMatchObject({ code: 'not_a_bot_session' })
  })
})
