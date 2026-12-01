import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { BOT_ITEMS_METHODS } from './bots-items'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'home-1' }

describe('bots.items.list catchUp', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => {
    vi.useRealTimers()
    stores.splice(0).forEach((store) => store.dispose())
  })

  it('filters window items in SQL, skips full counts, keeps older Needs you on status read, and honors since alone', async () => {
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
    store.set(
      doneItem.uid,
      { status: 'done', note: 'Restored the missing totals on exports.' },
      BOT,
      7_000
    )

    const listMethod = BOT_ITEMS_METHODS.find((method) => method.name === 'bots.items.list')!
    const rpcContext = {
      runtime: {
        bots: {
          assertEnabled: () => undefined,
          list: () => [{ id: BOT.botId, name: 'Helper', chatSessionId: 'home-1' }]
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
              othersLastEventId: `e${item.lastEventId}`,
              snoozedUntil: item.snoozedUntil,
              lastActivityAt: item.lastActivityAt,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
              closedAt: item.closedAt
            }))
        }
      }
    }
    type ListResult = {
      items: { uid: string; status: string }[]
      counts: Record<string, number>
      catchUp?: { cutoffAt: number; explicit?: true }
      nextCursor?: string
    }

    const since = 4_000
    // `since` alone implies catch-up, excludes items <= since in SQL, and skips GROUP BY counts.
    const rawWindow = await listMethod.handler(
      { botId: BOT.botId, since, limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    const windowResult = rawWindow as ListResult
    expect(windowResult.catchUp).toEqual({ cutoffAt: since, explicit: true })
    expect(windowResult.counts).toEqual({})
    expect(windowResult.items.map((item) => item.uid)).toEqual([doneItem.uid, newerWorking.uid])

    // Explicit status read keeps older Needs you items regardless of cutoff while skipping counts.
    const rawNeedsYou = await listMethod.handler(
      { botId: BOT.botId, catchUp: true, since, statuses: ['needs_you'], limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    const needsYouResult = rawNeedsYou as ListResult
    expect(needsYouResult.counts).toEqual({})
    expect(needsYouResult.items.map((item) => item.uid)).toEqual([oldAsk.uid])

    // Default 24h window uses fake clock cleanly.
    const fixedNow = 1_700_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(fixedNow)
    const rawDefault = await listMethod.handler(
      { botId: BOT.botId, catchUp: true, limit: 2 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    const defaultResult = rawDefault as ListResult
    expect(defaultResult.catchUp).toEqual({ cutoffAt: fixedNow - 24 * 60 * 60 * 1000 })
    expect(defaultResult.counts).toEqual({})
  })
})
