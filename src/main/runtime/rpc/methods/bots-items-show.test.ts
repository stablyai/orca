import { afterEach, describe, expect, it } from 'vitest'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { BotItemLinkJoin } from '../../../bots/bot-items-link-join'
import { eventViewOf } from '../../../bots/bot-items-rows'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { botItemViewsFromRows } from '../../../bots/bot-item-views'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'
import { BOT_ITEMS_METHODS } from './bots-items'

const ALPHA = makeTestBot({ id: 'bot-alpha', name: 'Alpha', folder: 'alpha' })
const BETA = makeTestBot({ id: 'bot-beta', name: 'Beta', folder: 'beta' })
const ALPHA_ACTOR = { kind: 'bot' as const, botId: ALPHA.id, chatId: 'chat-alpha' }
const BETA_ACTOR = { kind: 'bot' as const, botId: BETA.id, chatId: 'chat-beta' }

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function seedStore() {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  store.add(
    {
      ownerBotId: ALPHA.id,
      chatId: ALPHA_ACTOR.chatId,
      source: { kind: 'home', title: null },
      title: 'Alpha task',
      status: 'working',
      links: []
    },
    ALPHA_ACTOR
  )
  const betaItem = store.add(
    {
      ownerBotId: BETA.id,
      chatId: BETA_ACTOR.chatId,
      source: { kind: 'home', title: null },
      title: 'Beta task',
      status: 'working',
      links: []
    },
    BETA_ACTOR
  )
  store.comment(betaItem.uid, 'Waiting on review', BETA_ACTOR)
  return store
}

async function callShow(
  store: BotItemsStore,
  rawParams: { item: string; botId?: string; after?: string; callerSessionId?: string }
) {
  const showMethod = BOT_ITEMS_METHODS.find((method) => method.name === 'bots.items.show')!
  const bots = [ALPHA, BETA]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test join has no dispatch links and never calls workRuntime.
  const workRuntime = {} as never
  const join = new BotItemLinkJoin(
    workRuntime,
    () => ({ pr: {}, issue: {} }),
    () => []
  )
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {},
        enabled: () => true,
        list: () => bots
      },
      lookAround: {
        botOfLook: (sessionId: string) => (sessionId === 'look-alpha' ? ALPHA.id : null)
      },
      botItems: {
        store: () => store,
        showView: async (record: BotItemRecord, afterId: number, limit: number) => {
          const { rows, events } = store.showRows(record.uid, afterId, limit)
          const [view] = await botItemViewsFromRows(
            {
              join,
              bots: () => bots,
              owningChat: (item) =>
                ({
                  id: item.chatId,
                  kind: 'home',
                  title: 'Home Chat'
                }) satisfies BotItem['chat']
            },
            [record],
            rows,
            false
          )
          return { item: view!, events: events.map(eventViewOf) }
        }
      }
    }
  }
  const params = showMethod.params.parse(rawParams)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.show reads only these runtime properties.
  return await showMethod.handler(params, context as unknown as RpcContext)
}

describe('bots.items.show bot scoping', () => {
  it('scopes bots.items.show to the named bot while keeping unscoped reads working', async () => {
    const store = seedStore()
    const scoped = await callShow(store, {
      item: '2',
      botId: BETA.id,
      after: 'e2',
      callerSessionId: 'look-alpha'
    })
    expect(scoped.item).toMatchObject({
      number: 2,
      title: 'Beta task',
      owner: { botId: BETA.id, name: BETA.name }
    })
    expect(scoped.events).toHaveLength(1)
    expect(scoped.events[0]).toMatchObject({
      kind: 'commented',
      data: { text: 'Waiting on review' }
    })

    await expect(callShow(store, { item: '1', botId: BETA.id })).rejects.toMatchObject({
      code: 'not_found',
      message: `Item 1 is not Beta's. Run \`orca bot item list --bot "Beta" --all\` to list its items.`
    })

    const unscoped = await callShow(store, { item: '2' })
    expect(unscoped.item).toMatchObject({
      number: 2,
      title: 'Beta task',
      owner: { botId: BETA.id, name: BETA.name }
    })
    expect(unscoped.events).toHaveLength(2)
  })

  it('rejects an unknown botId with bot_not_found like bots.items.list', async () => {
    const store = seedStore()
    await expect(callShow(store, { item: '2', botId: 'bot-missing' })).rejects.toThrow(
      'bot_not_found'
    )
  })
})
