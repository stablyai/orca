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

  it('routes local desktop connectors locally without Orca Cloud and keeps session/look-around/tidy-up/wake context checks', async () => {
    const act = vi.fn<LocalChatActions['act']>(async () => ({
      ok: true,
      result: { target: { ref: 'lark:cli_1:oc_2', label: 'Ops' } }
    }))
    cleanups.push(
      registerLocalChatActions({
        source: 'lark',
        places: async () => [],
        capabilities: async () => null,
        act
      })
    )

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

    wakingTarget = { key: { source: 'lark', externalId: 'cli_1:oc_1' }, place: 'Ops' }
    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'lark',
        verb: 'post',
        ref: 'lark:cli_1:oc_2',
        args: { text: 'from teammate' }
      },
      makeContext({ features: null })
    )
    expect(act.mock.calls[1]?.[1]).toMatchObject({ wakingTarget })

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
    expect(act).toHaveBeenCalledTimes(3)

    lookAround = false
    tidyUp = true
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
        makeContext({ features: null })
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })

    tidyUp = false
    sessionBot = null
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
        makeContext({ features: null })
      )
    ).rejects.toMatchObject({ code: 'not_a_bot_session' })
  })

  it('forwards context.signal to local chat adapters and short-circuits already-aborted requests', async () => {
    const act = vi.fn(async () => ({ ok: true as const, result: {} }))
    cleanups.push(
      registerLocalChatActions({
        source: 'lark',
        places: async () => [],
        capabilities: async () => null,
        act
      })
    )
    const controller = new AbortController()
    await CONNECTOR_ACT_METHOD.handler(
      { sessionId: 's1', source: 'lark', verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
      { ...makeContext({ features: null }), signal: controller.signal }
    )
    expect(act).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ signal: controller.signal })
    )

    controller.abort()
    const aborted = await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: 's1',
        source: 'lark',
        verb: 'post',
        ref: 'lark:cli_1:oc_2',
        args: { text: 'x' }
      },
      { ...makeContext({ features: null }), signal: controller.signal }
    )
    expect(aborted).toMatchObject({ ok: false, refusal: 'request_aborted' })
    expect(act).toHaveBeenCalledTimes(1)
  })

  it('refuses a bare cross-app ref like ENG-42 against an explicit lark workspace even when source is omitted', async () => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: 's1',
          verb: 'find',
          ref: 'ENG-42',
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

  it('enforces look-around and tidy-up guards on the verified caller session even when params.sessionId spoofs another chat', async () => {
    const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
    const LOOK_SESSION = '22222222-2222-4222-8222-222222222222'
    const TIDY_SESSION = '33333333-3333-4333-8333-333333333333'
    const makeVerifiedContext = (callerSessionId: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these runtime and caller fields.
      ({
        ...makeContext({ features: ['actions'] }),
        runtime: {
          ...makeContext({ features: ['actions'] }).runtime,
          lookAround: {
            botOfLook: (id: string) => (id === LOOK_SESSION ? 'bot-1' : null),
            botOfTidyUp: (id: string) => (id === TIDY_SESSION ? 'bot-1' : null)
          }
        },
        orchestrationCaller: {
          address: `orca_session_id:${callerSessionId}`,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: callerSessionId,
          sessionId: callerSessionId,
          workspaceId: 'w'
        }
      }) as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]

    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: HOME_CHAT,
          verb: 'post',
          ref: 'slack:T1:C1',
          args: { text: 'bypass attempt' }
        },
        makeVerifiedContext(LOOK_SESSION)
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })
    expect(postConnectorAction).not.toHaveBeenCalled()

    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: HOME_CHAT,
        verb: 'read',
        ref: 'slack:T1:C1',
        args: {}
      },
      makeVerifiedContext(LOOK_SESSION)
    )
    expect(postConnectorAction).toHaveBeenCalledTimes(1)

    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: HOME_CHAT,
          verb: 'read',
          ref: 'slack:T1:C1',
          args: {}
        },
        makeVerifiedContext(TIDY_SESSION)
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })
    expect(postConnectorAction).toHaveBeenCalledTimes(1)
  })
})
