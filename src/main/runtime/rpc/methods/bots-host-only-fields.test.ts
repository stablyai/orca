// Every RPC answer that carries a bot leaves out its host-only fields: the read-state intent fence never reaches a
// client, whichever method returned the bot.
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { RpcContext } from '../core'
import { BOT_CREATE_METHOD } from './bots-create'
import { BOT_LOOK_AROUND_METHODS } from './bots-look-around'
import { BOT_METHODS } from './bots'

vi.mock('../../../bots/bot-chat-session', () => ({
  runtimeBotChats: () => ({ sendToChat: async () => {} })
}))
vi.mock('./bots-list-facts', () => ({ listedBotsFacts: async () => ({}) }))

const fenced = {
  id: 'b1',
  name: 'Eng',
  agent: 'codex',
  itemsSeen: 4,
  itemIntentFence: [['win-1', 3]]
} as const

function context(): RpcContext {
  const bot = { ...fenced }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each method here reads only these runtime fields.
  return {
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [bot],
        listing: () => ({ bots: [bot] }),
        update: async () => bot,
        setAvatarImage: async () => bot,
        create: async () => bot,
        createFromOffer: async () => ({ existing: true, bot })
      },
      lookAround: { botOfLook: () => null },
      listRepos: () => [],
      getWebhooks: () => null,
      servesWithoutWindow: () => false,
      getUIState: () => ({}),
      getConnectorCloud: () => null
    }
  } as unknown as RpcContext
}

async function call(
  methods: readonly { name: string; params: unknown; handler: unknown }[],
  name: string,
  params: unknown
): Promise<unknown> {
  const method = methods.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every method here parses with a zod schema or takes none.
  const schema = method.params as { parse: (value: unknown) => unknown } | null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a method's handler takes its parsed params and a context.
  const handler = method.handler as (params: unknown, context: RpcContext) => Promise<unknown>
  return handler(schema ? schema.parse(params) : undefined, context())
}

function botOf(result: unknown): Partial<Bot> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each of these answers carries the bot under `bot`.
  return (result as { bot: Partial<Bot> }).bot
}

describe('bot-returning RPC answers', () => {
  it.each([
    ['bots.update', BOT_METHODS, { botId: 'b1', updates: { name: 'Docs' } }],
    [
      'bots.avatar.upload',
      BOT_METHODS,
      { botId: 'b1', png: Buffer.from('png').toString('base64') }
    ],
    ['bots.create', [BOT_CREATE_METHOD], { name: 'Docs', agent: 'codex', takingOver: true }],
    ['bots.create', [BOT_CREATE_METHOD], { name: 'Docs', agent: 'codex' }],
    [
      'bots.create',
      [BOT_CREATE_METHOD],
      { name: 'Docs', agent: 'codex', fromOffer: { botId: 'b1', offerId: 'o1' } }
    ],
    ['bots.lookAround.set', BOT_LOOK_AROUND_METHODS, { botId: 'b1', on: true }]
  ] as const)('%s (case %#) leaves out the intent fence', async (name, methods, params) => {
    const bot = botOf(await call(methods, name, params))
    expect(bot).toMatchObject({ id: 'b1', itemsSeen: 4 })
    expect(bot).not.toHaveProperty('itemIntentFence')
  })

  it('bots.list leaves out the intent fence and keeps the marks map', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.list answers its bots under `bots`.
    const result = (await call(BOT_METHODS, 'bots.list', undefined)) as { bots: Partial<Bot>[] }
    expect(result.bots).toHaveLength(1)
    expect(result.bots[0]).toMatchObject({ id: 'b1', itemsSeen: 4, itemActivityMarks: {} })
    expect(result.bots[0]).not.toHaveProperty('itemIntentFence')
  })
})
