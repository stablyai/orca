// Owner writes from a paired device name items by uid: a number there may be another computer's.
import { afterEach, describe, expect, it } from 'vitest'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const BOT = makeTestBot({ id: 'bot-1' })
const REFUSED = /isn't an item uid\. From another device, items are named by uid/

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function seeded(): { store: BotItemsStore; first: BotItemRecord; second: BotItemRecord } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const add = (title: string) =>
    store.get(
      store.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        AGENT
      ).uid
    )!
  return { store, first: add('First'), second: add('Second') }
}

type Caller = 'window' | 'paired' | 'paired-agent'

function contextFor(store: BotItemsStore, caller: Caller): RpcContext {
  const context = {
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: () => store,
        changed: () => {},
        sendOwedMail: async () => {}
      }
    },
    ...(caller === 'window' ? { caller: { kind: 'desktop' } } : {}),
    ...(caller === 'paired' ? { pairedDeviceId: 'device_a' } : {}),
    ...(caller === 'paired-agent'
      ? { pairedDeviceId: 'device_a', caller: { kind: 'paired-device', agent: true } }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these context parts
  return context as unknown as RpcContext
}

async function run(name: string, store: BotItemsStore, caller: Caller, params: unknown) {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the params are parsed by this same method's schema
  const handler = method.handler as (params: unknown, context: RpcContext) => Promise<unknown>
  return await handler(method.params.parse(params), contextFor(store, caller))
}

/** What a refused call must leave as it was: every item's status and the event log. */
const snapshot = (store: BotItemsStore, items: readonly BotItemRecord[]) => ({
  latest: store.latestEventId('bot-1'),
  items: items.map((item) => store.get(item.uid))
})

describe('owner item writes from a paired device', () => {
  it.each([
    ['number first', (n: string, uid: string) => [n, uid]],
    ['uid first', (n: string, uid: string) => [uid, n]]
  ])('refuses a status batch that mixes a number in (%s), writing nothing', async (_, order) => {
    const { store, first, second } = seeded()
    const before = snapshot(store, [first, second])

    await expect(
      run('bots.items.owner.status', store, 'paired', {
        botId: 'bot-1',
        items: order(String(first.number), second.uid),
        status: 'done'
      })
    ).rejects.toThrow(REFUSED)

    expect(snapshot(store, [first, second])).toEqual(before)
  })

  it.each([
    ['number first', (n: string, uid: string) => [n, uid]],
    ['uid first', (n: string, uid: string) => [uid, n]]
  ])('refuses a snooze batch that mixes a number in (%s), writing nothing', async (_, order) => {
    const { store, first, second } = seeded()
    const before = snapshot(store, [first, second])

    await expect(
      run('bots.items.owner.snooze', store, 'paired', {
        botId: 'bot-1',
        items: order(String(first.number), second.uid).map((item) => ({
          item,
          othersLastEventId: 'e0'
        })),
        until: Date.now() + 60_000
      })
    ).rejects.toThrow(REFUSED)

    expect(snapshot(store, [first, second])).toEqual(before)
  })

  it('refuses a comment naming an item by number, posting nothing', async () => {
    const { store, first, second } = seeded()
    const before = snapshot(store, [first, second])

    await expect(
      run('bots.items.owner.comment', store, 'paired', {
        botId: 'bot-1',
        item: ` ${first.number} `,
        text: 'Looks good'
      })
    ).rejects.toThrow(REFUSED)

    expect(snapshot(store, [first, second])).toEqual(before)
  })

  it('refuses an agent on a paired device as before, ahead of the selector check', async () => {
    const { store, first } = seeded()

    await expect(
      run('bots.items.owner.status', store, 'paired-agent', {
        botId: 'bot-1',
        items: [String(first.number)],
        status: 'done'
      })
    ).rejects.toThrow('Only your owner changes items this way, in Orca.')
  })

  it('takes uids from a paired device and numbers from this computer’s own window', async () => {
    const { store, first, second } = seeded()

    await run('bots.items.owner.status', store, 'paired', {
      botId: 'bot-1',
      items: [first.uid, ` ${second.uid} `],
      status: 'done'
    })
    expect(store.get(first.uid)?.status).toBe('done')
    expect(store.get(second.uid)?.status).toBe('done')

    await run('bots.items.owner.status', store, 'window', {
      botId: 'bot-1',
      items: [String(first.number)],
      status: 'working'
    })
    expect(store.get(first.uid)?.status).toBe('working')
  })

  it('still opens an item by number from a paired device: links in an agent’s output name its own computer’s numbers', async () => {
    const { store, first } = seeded()
    const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.show')!
    const context = contextFor(store, 'paired')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the show handler reads views and events too
    const botItems = (context.runtime as unknown as { botItems: Record<string, unknown> }).botItems
    botItems.views = async (records: readonly BotItemRecord[]) =>
      records.map((record) => ({ uid: record.uid, title: record.title, status: record.status }))
    botItems.events = async () => []

    const shown = await method.handler(
      method.params.parse({ item: String(first.number), newest: false }),
      context
    )

    expect(shown).toMatchObject({ item: { uid: first.uid } })
  })
})
