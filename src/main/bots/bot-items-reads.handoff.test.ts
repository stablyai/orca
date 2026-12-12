import { afterEach, describe, expect, it } from 'vitest'
import { BotItemsStore } from './bot-items-store'

describe('BotItemsStore.list chatIds handoff scoping', () => {
  let store: BotItemsStore | null = null

  afterEach(() => {
    store?.dispose()
    store = null
  })

  it('includes items handed off from a scoped group chat even when stored in Home Chat', () => {
    store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot' as const, botId: 'linden', chatId: 'home-linden' }

    const handoff = store.add(
      {
        ownerBotId: 'linden',
        chatId: 'home-linden',
        source: { kind: 'home', title: null },
        madeBy: { botId: 'kestrel', chatId: 'harbor-kestrel' },
        title: 'Handoff from Harbor',
        status: 'planned',
        links: []
      },
      actor
    )
    const direct = store.add(
      {
        ownerBotId: 'linden',
        chatId: 'harbor-linden',
        source: { kind: 'chat', title: 'Harbor' },
        title: 'Direct Harbor item',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'linden', chatId: 'harbor-linden' }
    )
    store.add(
      {
        ownerBotId: 'linden',
        chatId: 'home-linden',
        source: { kind: 'home', title: null },
        title: 'Unrelated Home Chat item',
        status: 'planned',
        links: []
      },
      actor
    )

    const scoped = store.list({
      botId: 'linden',
      chatIds: ['harbor-kestrel', 'harbor-linden'],
      statuses: ['planned', 'working', 'waiting', 'needs_you'],
      limit: 50
    })

    expect(scoped.items.map((item) => item.uid).sort()).toEqual([direct.uid, handoff.uid].sort())
    expect(scoped.counts).toEqual({ planned: 1, working: 1 })
  })
})
