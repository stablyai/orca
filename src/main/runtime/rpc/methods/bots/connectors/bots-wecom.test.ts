// A teammate's WeCom state read stays on the shared bot and never carries its pairing code.
import { describe, expect, it } from 'vitest'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import { WECOM_CONNECT_ERRORS } from '#shared/connector-bot-wecom-contract'
import type { Bot } from '#shared/bot-types'
import { teammateAgentRefusal } from '../../../../../bots/team-share/teammate-call-admission'
import {
  serializeWecomConnect,
  wecomConnectRefusal
} from '../../../../../wecom/wecom-setup-service'
import type { RpcContext } from '../../../core'
import { BOT_WECOM_METHODS } from './bots-wecom'

const SHARED_BOT_ID = 'bot-shared'
const OTHER_BOT_ID = 'bot-other'

const statuses = (botId: string) => [
  { wecomBotId: 'wecom_one', botId, wsState: 'connected' as const, pairingCode: '482913' }
]

function context(scopeBotId?: string) {
  const seen: (string | undefined)[] = []
  const ctx = {
    callerScope: scopeBotId
      ? { kind: 'bot-share', botId: scopeBotId, accountId: 'acc' }
      : undefined,
    runtime: {
      parts: {
        bots: {
          wecomHost: {
            listBotStates: async (botId?: string) => {
              seen.push(botId)
              return [...statuses(SHARED_BOT_ID), ...statuses(OTHER_BOT_ID)].filter(
                (status) => !botId || status.botId === botId
              )
            }
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only callerScope and the wecom host.
  return { ctx: ctx as unknown as RpcContext, seen }
}

async function state(params: { botId?: string }, ctx: RpcContext): Promise<unknown> {
  const method = BOT_WECOM_METHODS.find((entry) => entry.name === 'bots.wecom.state')!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test.
  return (method.handler as (p: unknown, c: RpcContext) => Promise<unknown>)(params, ctx)
}

describe('bots.wecom.state', () => {
  it('refuses a teammate who names another bot', async () => {
    const { ctx, seen } = context(SHARED_BOT_ID)
    await expect(state({ botId: OTHER_BOT_ID }, ctx)).rejects.toThrow('method_not_found')
    expect(seen).toEqual([])
  })

  it('reads only the shared bot and strips its pairing code for a teammate', async () => {
    const { ctx, seen } = context(SHARED_BOT_ID)
    const answer = await state({}, ctx)
    expect(seen).toEqual([SHARED_BOT_ID])
    expect(answer).toMatchObject({
      ok: true,
      value: { bots: [{ wecomBotId: 'wecom_one', botId: SHARED_BOT_ID }] }
    })
    expect(JSON.stringify(answer)).not.toContain('pairingCode')
  })

  it('keeps the pairing code for the owner', async () => {
    const { ctx, seen } = context()
    const answer = await state({}, ctx)
    expect(seen).toEqual([undefined])
    expect(answer).toMatchObject({
      ok: true,
      value: {
        bots: [
          { wecomBotId: 'wecom_one', botId: SHARED_BOT_ID, pairingCode: '482913' },
          { wecomBotId: 'wecom_one', botId: OTHER_BOT_ID, pairingCode: '482913' }
        ]
      }
    })
  })
})

function bot(links: { wecomBotId: string }[]): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot record for the refusal check.
  return { id: SHARED_BOT_ID, wecomBots: links } as unknown as Bot
}

describe('wecomConnectRefusal', () => {
  it('refuses a ninth link before the socket opens, but allows a replacement', () => {
    const links = Array.from({ length: BOT_MAX_CONNECTOR_WORKSPACES }, (_, index) => ({
      wecomBotId: `wecom_${index}`
    }))
    const input = { botId: SHARED_BOT_ID, wecomBotId: 'wecom_new', secret: 'TEST_ONLY_secret' }
    expect(wecomConnectRefusal([bot(links)], input)).toBe(WECOM_CONNECT_ERRORS.tooManyLinks)
    expect(wecomConnectRefusal([bot(links)], { ...input, wecomBotId: 'wecom_0' })).toBeNull()
  })

  it('lets a teammate connect a link the shared bot does not have yet', () => {
    const scope = { kind: 'bot-share' as const, botId: SHARED_BOT_ID, accountId: 'acc' }
    expect(
      teammateAgentRefusal(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the predicate needs no runtime for a kept method.
        {} as RpcContext,
        scope,
        'bots.wecom.connect',
        { botId: SHARED_BOT_ID, wecomBotId: 'wecom_new', secret: 'TEST_ONLY_secret' }
      )
    ).toBeNull()
  })
})

describe('serializeWecomConnect', () => {
  it('runs setups for one BotID one after another', async () => {
    const order: string[] = []
    const first = serializeWecomConnect('wecom_one', async () => {
      order.push('first-start')
      await Promise.resolve()
      order.push('first-end')
      return 1
    })
    const second = serializeWecomConnect('wecom_one', async () => {
      order.push('second-start')
      return 2
    })
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(order).toEqual(['first-start', 'first-end', 'second-start'])
  })
})
