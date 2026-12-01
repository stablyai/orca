import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import type { BotModelChat } from '../../../../shared/bots/bot-model-change'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcContext } from '../core'
import { BOT_MODEL_METHODS } from './bots-model'
import { planRestoredChats } from '../../../bots/bot-model-chat-batch'

vi.mock('../../../bots/bot-of-caller', () => ({
  BOT_TOKEN_ENDED: 'ended',
  botOfCaller: () => null,
  // A bot run's token names its bot, as the tool relay does.
  botOfToken: (runtime: { bots: { list: () => Bot[] } }, token?: string) => {
    const bot = runtime.bots.list().find((entry) => entry.id === token)
    return bot ? { kind: 'bot', bot } : { kind: 'owner' }
  }
}))

const BUILDER = makeTestBot({ id: 'builder', name: 'Builder', agent: 'codex' })
const DISCORD = makeTestBot({ id: 'discord', name: 'Discord', agent: 'codex' })

let bots: Bot[]
let db: OrchestrationDb
let dir: string

beforeEach(() => {
  bots = [BUILDER, DISCORD]
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-model-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function context(extra: Partial<RpcContext> = {}): RpcContext {
  const runtime = {
    bots: {
      assertEnabled: () => {},
      enabled: () => true,
      list: () => bots,
      update: async (id: string, edit: BotHostUpdates | ((bot: Bot) => BotHostUpdates)) => {
        const bot = bots.find((entry) => entry.id === id)!
        const next = applyBotUpdates(bot, typeof edit === 'function' ? edit(bot) : edit)
        bots = bots.map((entry) => (entry.id === id ? next : entry))
        return next
      }
    },
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => db,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the runtime members built above.
  return { runtime, ...extra } as unknown as RpcContext
}

function method(name: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test passes that method's own params shape.
  return BOT_MODEL_METHODS.find((entry) => entry.name === name)!.handler as unknown as (
    params: Record<string, unknown>,
    context: RpcContext
  ) => Promise<Record<string, unknown> & { receiptId?: string | null }>
}

const launchOf = (id: string) => bots.find((bot) => bot.id === id)?.launch

describe('bots.model', () => {
  it('puts back only what its own kept receipt changed, and only while nothing changed it since', async () => {
    const set = await method('bots.model.set')(
      { botId: 'builder', model: 'gpt-6.1-terra', effort: 'high', scope: 'defaults' },
      context()
    )
    expect(launchOf('builder')).toEqual({ model: 'gpt-6.1-terra', options: { effort: 'high' } })
    expect(typeof set.receiptId).toBe('string')
    // An id already holding a receipt never takes another set's.
    await expect(
      method('bots.model.set')(
        { botId: 'builder', model: 'gpt-6.1-sol', scope: 'defaults', receiptId: set.receiptId },
        context()
      )
    ).rejects.toThrow(/already in use/)

    // A receipt this host never kept is no way to write values.
    await expect(method('bots.model.restore')({ receiptId: 'made-up' }, context())).rejects.toThrow(
      /No model change made-up/
    )

    await method('bots.model.restore')({ receiptId: set.receiptId }, context())
    // No launch before: none after, not one holding the old defaults.
    expect(launchOf('builder')).toBeUndefined()

    const again = await method('bots.model.set')(
      { botId: 'builder', model: 'gpt-6.1-terra', effort: 'high', scope: 'defaults' },
      context()
    )
    bots = bots.map((bot) =>
      bot.id === 'builder' ? { ...bot, launch: { model: 'gpt-6.1-sol' } } : bot
    )
    const skipped = await method('bots.model.restore')({ receiptId: again.receiptId }, context())
    expect(skipped.launch).toMatchObject({ outcome: 'skipped-changed' })
    expect(launchOf('builder')).toEqual({ model: 'gpt-6.1-sol' })
  })

  it('lets a bot’s own run change only its own bot, and nothing over a pairing', async () => {
    const set = method('bots.model.set')
    const params = { botId: 'discord', model: 'gpt-6.1-terra', scope: 'defaults' }
    await expect(set({ ...params, botToken: 'builder' }, context())).rejects.toThrow(
      /only its own model/
    )
    await expect(set(params, context({ pairedDeviceId: 'phone-1' }))).rejects.toThrow(/pairing/)
    await expect(
      method('bots.model.read')({ botId: 'discord' }, context({ pairedDeviceId: 'phone-1' }))
    ).rejects.toThrow(/pairing/)
    expect(launchOf('discord')).toBeUndefined()

    const own = await set({ ...params, botToken: 'discord' }, context())
    expect(launchOf('discord')).toEqual({ model: 'gpt-6.1-terra' })
    // Its receipt follows the same rule.
    await expect(
      method('bots.model.restore')({ receiptId: own.receiptId, botToken: 'builder' }, context())
    ).rejects.toThrow(/only its own model/)
    expect(launchOf('discord')).toEqual({ model: 'gpt-6.1-terra' })
  })

  it('restores a chat only while it holds what the set wrote, and only while it is still the bot’s', () => {
    const chat = (sessionId: string, current: BotModelChat['current'], skip?: 'worker') => ({
      sessionId,
      id: sessionId,
      title: null,
      home: false,
      closed: false,
      provider: 'codex',
      current,
      ...(skip ? { skip } : {})
    })
    const applied = { model: 'gpt-6.1-terra', effort: 'high' }
    const previous = { model: 'gpt-6.1-sol', effort: null }
    const plan = planRestoredChats(
      {
        chats: ['as-left', 'picked-since', 'now-a-worker', 'gone', 'cut-off'].map((sessionId) => ({
          sessionId,
          previous,
          applied,
          // A set cut off around this write never confirmed it landed.
          confirmed: sessionId !== 'cut-off'
        }))
      },
      new Map([
        ['as-left', chat('as-left', applied)],
        ['picked-since', chat('picked-since', { model: 'gpt-5.4', effort: 'high' })],
        ['now-a-worker', chat('now-a-worker', applied, 'worker')],
        ['cut-off', chat('cut-off', applied)]
      ])
    )
    expect(
      plan.map(({ target, expected, outcome }) => ({
        target: target?.(applied),
        expected,
        outcome
      }))
    ).toEqual([
      { target: previous, expected: applied, outcome: undefined },
      { target: undefined, expected: undefined, outcome: 'skipped-changed' },
      { target: undefined, expected: undefined, outcome: 'skipped-worker' },
      { target: undefined, expected: undefined, outcome: 'refused' },
      { target: undefined, expected: undefined, outcome: 'refused' }
    ])
  })
})
