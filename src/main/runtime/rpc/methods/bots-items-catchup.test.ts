import { afterEach, describe, expect, it } from 'vitest'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { BOT_ITEMS_METHODS } from './bots-items'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'home-1' }

describe('bots.items.list catchUp', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  it('includes closed items and appends older Needs you items past the first page', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)

    const oldAsk = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Export format',
        status: 'planned',
        links: []
      },
      BOT,
      1_000
    )
    store.set(
      oldAsk.uid,
      {
        status: 'needs_you',
        comment: 'CSV works in Excel. JSON keeps nested fields.',
        ask: {
          context: 'CSV works in Excel. JSON keeps nested fields.',
          questions: [
            {
              prompt: 'Which export format?',
              options: [{ label: 'CSV' }, { label: 'JSON' }],
              recommended: 0
            }
          ]
        }
      },
      BOT,
      1_500
    )

    const newerWorking = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Search fix',
        status: 'working',
        links: []
      },
      BOT,
      5_000
    )

    const doneItem = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Restore export totals',
        status: 'working',
        links: []
      },
      BOT,
      6_000
    )
    store.done(doneItem.uid, 'Restored the missing totals on exports.', BOT, 7_000)

    const listMethod = BOT_ITEMS_METHODS.find((method) => method.name === 'bots.items.list')!
    const result = (await listMethod.handler(
      { botId: BOT.botId, catchUp: true, limit: 2 },
      {
        runtime: {
          bots: {
            assertEnabled: () => undefined,
            list: () => [{ id: BOT.botId, name: 'Helper', chatSessionId: null }]
          },
          botItems: {
            store: () => store,
            views: async (items: readonly BotItemRecord[]) =>
              items.map((item) => ({
                uid: item.uid,
                number: item.number,
                owner: { botId: item.ownerBotId, name: 'Helper' },
                title: item.title,
                description: item.description,
                doneMeans: item.doneMeans,
                status: item.status,
                chat: { id: item.chatId, kind: 'home' as const, title: null },
                madeBy: null,
                question: null,
                closeNote: item.closeNote,
                wait: null,
                links: [],
                version: item.version,
                lastEventId: `e${item.lastEventId}`,
                othersLastEventId: `e${item.othersLastEventId}`,
                snoozedUntil: item.snoozedUntil,
                lastActivityAt: item.lastActivityAt,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
                closedAt: item.closedAt
              }))
          }
        }
      } as never
    )) as {
      items: Array<{ uid: string; status: string }>
      catchUp?: { cutoffAt: number | null; unavailable?: true }
      nextCursor?: string
    }

    expect(result.catchUp).toEqual({ cutoffAt: null })
    expect(result.items.map((item) => item.uid)).toEqual([
      doneItem.uid,
      newerWorking.uid,
      oldAsk.uid
    ])
    expect(result.nextCursor).toBe(`${newerWorking.lastActivityAt}:${newerWorking.number}`)
  })
})
