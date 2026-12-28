// Incident (#81891): every automation link re-read the host's automations, and each read copies and
// sorts them all, so viewing a long item list could hold the main process for over a second.
import { expect, it } from 'vitest'
import { botItemViewsFromRows } from './bot-item-views'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsStore } from './bot-items-store'

it('reads the automations once however many items link one', async () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const items = Array.from({ length: 200 }, (_, index) => {
      const { uid } = store.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: `Item ${index}`,
          status: 'working',
          links: [{ kind: 'automation', ref: index === 199 ? 'gone' : `a${index}` }]
        },
        { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        1_800_000_000_000
      )
      return store.get(uid)!
    })
    let reads = 0
    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation links read no worker state.
      {} as never,
      () => ({ pr: {}, issue: {} }),
      () => {
        reads += 1
        return Array.from({ length: 199 }, (_, index) => ({
          id: `a${index}`,
          name: `Check ${index}`,
          enabled: true
        }))
      }
    )
    const views = await botItemViewsFromRows(
      { join, bots: () => [], owningChat: () => ({ id: 'chat-1', kind: 'home', title: null }) },
      items,
      store.viewRows(items.map((item) => item.uid)),
      true
    )
    expect(reads).toBe(1)
    expect(views[7]!.links).toEqual([
      { kind: 'automation', ref: 'a7', name: 'Check 7', active: true }
    ])
    expect(views[199]!.links).toEqual([
      { kind: 'automation', ref: 'gone', name: null, active: false }
    ])
  } finally {
    store.dispose()
  }
})
