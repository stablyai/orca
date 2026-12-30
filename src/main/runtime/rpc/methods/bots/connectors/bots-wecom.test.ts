// A teammate's WeCom state read stays on the shared bot and never carries its pairing code.
import { describe, expect, it, vi } from 'vitest'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import { WECOM_CONNECT_ERRORS } from '#shared/connector-bot-wecom-contract'
import type { Bot } from '#shared/bot-types'
import { teammateAgentRefusal } from '../../../../../bots/team-share/teammate-call-admission'
import {
  connectAndSaveWecomBot,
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

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = BOT_WECOM_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test.
  return (method.handler as (p: unknown, c: RpcContext) => Promise<unknown>)(params, ctx)
}

const state = (params: { botId?: string }, ctx: RpcContext) => call('bots.wecom.state', params, ctx)

function retryContext(scopeBotId?: string) {
  const ctx = {
    callerScope: scopeBotId
      ? { kind: 'bot-share', botId: scopeBotId, accountId: 'acc' }
      : undefined,
    runtime: {
      parts: {
        bots: {
          wecomHost: {
            credentialStore: {
              getBot: async () => ({
                wecomBotId: 'wecom_one',
                secret: 'TEST_ONLY_secret',
                botId: SHARED_BOT_ID,
                installationId: 'i1',
                updatedAt: 'now'
              })
            },
            connectBot: async () => ({ kind: 'connected' }),
            listBotStates: async () => statuses(SHARED_BOT_ID)
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry handler reads only callerScope and the wecom host.
  return ctx as unknown as RpcContext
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

describe('bots.wecom.retry answers', () => {
  const params = { botId: SHARED_BOT_ID, wecomBotId: 'wecom_one' }

  it('never gives a teammate the pairing code', async () => {
    const answer = await call('bots.wecom.retry', params, retryContext(SHARED_BOT_ID))
    expect(answer).toMatchObject({
      ok: true,
      value: { status: 'connected', bot: { wecomBotId: 'wecom_one' } }
    })
    expect(JSON.stringify(answer)).not.toContain('482913')
  })

  it('keeps the pairing code for the owner', async () => {
    const answer = await call('bots.wecom.retry', params, retryContext())
    expect(JSON.stringify(answer)).toContain('482913')
  })
})

describe('bots.wecom.disconnect', () => {
  it('waits for an in-flight setup of the same BotID', async () => {
    const events: string[] = []
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const held = serializeWecomConnect('wecom_one', async () => {
      await gate
      return 'held'
    })
    const ctx = {
      runtime: {
        parts: {
          bots: {
            wecomHost: {
              credentialStore: { getBot: async () => null },
              disconnectBot: async () => {
                events.push('disconnected')
              }
            },
            records: { update: async () => undefined }
          }
        }
      }
    }
    const pending = call(
      'bots.wecom.disconnect',
      { botId: SHARED_BOT_ID, wecomBotId: 'wecom_one' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the disconnect handler reads only the wecom host and records update.
      ctx as unknown as RpcContext
    )
    await Promise.resolve()
    expect(events).toEqual([])
    release!()
    await held
    await pending
    expect(events).toEqual(['disconnected'])
  })
})

describe('connectAndSaveWecomBot access', () => {
  const input = { botId: SHARED_BOT_ID, wecomBotId: 'wecom_one', secret: 'TEST_ONLY_secret' }
  const setupHost = () => ({
    connectBot: vi.fn(async () => ({ kind: 'connected' })),
    saveBot: vi.fn(async () => ({ ...input, installationId: 'i1', updatedAt: 'now' })),
    disconnectBot: vi.fn(async () => undefined),
    listBotStates: async () => statuses(SHARED_BOT_ID)
  })

  it('saves nothing and closes the opened socket when access ends during the subscribe', async () => {
    const host = setupHost()
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub for the access gate.
      connectAndSaveWecomBot(host as never, input, undefined, () => {
        throw new Error('denied')
      })
    ).rejects.toThrow('denied')
    expect(host.saveBot).not.toHaveBeenCalled()
    expect(host.disconnectBot).toHaveBeenCalledWith('wecom_one', { deleteCredentials: false })
  })

  it('saves the credential while access still holds', async () => {
    const host = setupHost()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub for the access gate.
    const result = await connectAndSaveWecomBot(host as never, input, undefined, () => undefined)
    expect(result).toMatchObject({ status: 'connected' })
    expect(host.saveBot).toHaveBeenCalledOnce()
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
