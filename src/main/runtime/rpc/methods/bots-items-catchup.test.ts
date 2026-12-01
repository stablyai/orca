import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { botRulesSections } from '../../../bots/bot-preamble'
import { BOT_ITEMS_METHODS } from './bots-items'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'home-1' }

describe('bots.items.list catchUp', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => {
    vi.useRealTimers()
    stores.splice(0).forEach((store) => store.dispose())
  })

  it('skips counts on status/catch-up reads, applies SQL since with status, and excludes snoozed items before hydration', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)

    const fixedNow = 1_700_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(fixedNow)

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

    const snoozedAsk = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Snoozed decision',
        status: 'planned',
        links: []
      },
      BOT,
      2_000
    )
    store.set(snoozedAsk.uid, { status: 'needs_you', comment: 'Later' }, BOT, 2_500)
    store.ownerSnooze(
      {
        items: [
          { uid: snoozedAsk.uid, othersLastEventId: store.get(snoozedAsk.uid)!.lastEventId }
        ],
        until: fixedNow + 60_000
      },
      { kind: 'owner' },
      fixedNow
    )

    const doneBefore = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Old done item',
        status: 'working',
        links: []
      },
      BOT,
      3_000
    )
    store.set(doneBefore.uid, { status: 'done', note: 'Finished earlier.' }, BOT, 3_500)

    const doneAfter = store.add(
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
      doneAfter.uid,
      { status: 'done', note: 'Restored the missing totals on exports.' },
      BOT,
      7_000
    )

    const hydratedUids: string[] = []
    const listMethod = BOT_ITEMS_METHODS.find((method) => method.name === 'bots.items.list')!
    const rpcContext = {
      runtime: {
        bots: {
          assertEnabled: () => undefined,
          list: () => [{ id: BOT.botId, name: 'Helper', chatSessionId: 'home-1' }]
        },
        botItems: {
          store: () => store,
          views: async (items: readonly BotItemRecord[]) => {
            hydratedUids.push(...items.map((item) => item.uid))
            return items.map((item) => ({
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
    }
    type ListResult = {
      items: { uid: string; status: string }[]
      counts: Record<string, number>
      catchUp?: { cutoffAt: number; explicit?: true }
      nextCursor?: string
    }

    // (1) Plain --status read runs no GROUP BY count.
    const plainStatus = (await listMethod.handler(
      { botId: BOT.botId, statuses: ['needs_you'], limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    )) as ListResult
    expect(plainStatus.counts).toEqual({})

    // (2) --since together with --status applies the SQL cutoff.
    const sinceStatus = (await listMethod.handler(
      { botId: BOT.botId, statuses: ['done'], since: 5_000, limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    )) as ListResult
    expect(sinceStatus.counts).toEqual({})
    expect(sinceStatus.catchUp).toEqual({ cutoffAt: 5_000, explicit: true })
    expect(sinceStatus.items.map((item) => item.uid)).toEqual([doneAfter.uid])

    // (3) Catch-up needs-you read excludes snoozed items in SQL so views/workers never hydrate them.
    hydratedUids.length = 0
    const catchUpNeedsYou = (await listMethod.handler(
      { botId: BOT.botId, statuses: ['needs_you'], catchUp: true, limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the runtime fields bots.items.list reads.
      rpcContext as never
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.items.list returns BotItemListView shape.
    )) as ListResult
    expect(catchUpNeedsYou.counts).toEqual({})
    expect(catchUpNeedsYou.items.map((item) => item.uid)).toEqual([oldAsk.uid])
    expect(hydratedUids).toEqual([oldAsk.uid])

    // (6) Preamble requires mergeStateStatus plus gh pr checks for PR readiness.
    const { rules } = botRulesSections('claude')
    expect(rules).toContain('mergeStateStatus')
    expect(rules).toContain('gh pr checks')
  })
})
