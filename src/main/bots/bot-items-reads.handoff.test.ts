import { afterEach, describe, expect, it } from 'vitest'
import { BotItemsStore } from './bot-items-store'

describe('BotItemsStore.list chatIds handoff scoping', () => {
  let store: BotItemsStore | null = null

  afterEach(() => {
    store?.dispose()
    store = null
  })

  it('includes Home Chat handoffs only when viaHandoff is enabled and keeps plain chatIds reads unchanged', () => {
    store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot' as const, botId: 'linden', chatId: 'home-linden' }

    const handoff = store.add(
      {
        ownerBotId: 'linden',
        chatId: 'home-linden',
        source: { kind: 'home', title: null },
        madeBy: { botId: 'kestrel', chatId: 'harbor-kestrel' },
        title: 'Handoff from Harbor into Home Chat',
        status: 'planned',
        links: []
      },
      actor
    )
    const crossGroupHandoff = store.add(
      {
        ownerBotId: 'linden',
        chatId: 'cinder-linden',
        source: { kind: 'chat', title: 'Cinder' },
        madeBy: { botId: 'kestrel', chatId: 'harbor-kestrel' },
        title: 'Handoff from Harbor addressed to Cinder',
        status: 'planned',
        links: []
      },
      { kind: 'bot', botId: 'linden', chatId: 'cinder-linden' }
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

    // Plain chatIds read (used by CLI --here/--chat and status-note pick) is unchanged: chat_id only.
    const plain = store.list({
      botId: 'linden',
      chatIds: ['harbor-kestrel', 'harbor-linden'],
      statuses: ['planned', 'working', 'waiting', 'needs_you'],
      limit: 50
    })
    expect(plain.items.map((item) => item.uid)).toEqual([direct.uid])
    expect(plain.counts).toEqual({ working: 1 })

    // Group Items read opts in via viaHandoff: includes Home Chat handoffs, not Cinder-addressed items.
    const groupScoped = store.list({
      botId: 'linden',
      chatIds: ['harbor-kestrel', 'harbor-linden'],
      viaHandoff: true,
      statuses: ['planned', 'working', 'waiting', 'needs_you'],
      limit: 50
    })
    expect(groupScoped.items.map((item) => item.uid).sort()).toEqual(
      [direct.uid, handoff.uid].sort()
    )
    expect(groupScoped.counts).toEqual({ planned: 1, working: 1 })

    // The Cinder-addressed handoff belongs to Cinder's scoped read instead.
    const cinderScoped = store.list({
      botId: 'linden',
      chatIds: ['cinder-linden'],
      viaHandoff: true,
      statuses: ['planned', 'working', 'waiting', 'needs_you'],
      limit: 50
    })
    expect(cinderScoped.items.map((item) => item.uid)).toEqual([crossGroupHandoff.uid])
    expect(cinderScoped.counts).toEqual({ planned: 1 })
  })
})
