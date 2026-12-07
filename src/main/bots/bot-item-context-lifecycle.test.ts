import { describe, expect, it } from 'vitest'
import { BotItemsStore } from './bot-items-store'

const BOT = { kind: 'bot' as const, botId: 'bot-1', chatId: 'sess-1' }

describe('item_context_bindings lifecycle hooks (create, close, reopen)', () => {
  it('dual-writes items.chat_id and origin + current active bindings on add with initialBinding', () => {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'bot-group-member-1',
        source: { kind: 'chat', title: 'Eng' },
        title: 'Build bindings',
        status: 'planned',
        links: [],
        initialBinding: {
          groupId: 'grp-1',
          sessionId: 'bot-group-member-1',
          tabId: 'tab-1',
          tabKind: 'group_room'
        }
      },
      BOT,
      1000
    )

    expect(store.get(uid)?.chatId).toBe('bot-group-member-1')
    const bindings = store.listContextBindings({ itemUid: uid })
    expect(bindings).toHaveLength(2)
    expect(bindings.map((b) => b.role).sort()).toEqual(['current', 'origin'])
    for (const binding of bindings) {
      expect(binding).toMatchObject({
        itemUid: uid,
        groupId: 'grp-1',
        botId: 'bot-1',
        sessionId: 'bot-group-member-1',
        tabId: 'tab-1',
        tabKind: 'group_room',
        state: 'active',
        createdAt: 1000,
        updatedAt: 1000,
        detachedAt: null,
        closedAt: null
      })
    }
    store.dispose()
  })

  it('writes default origin + current bindings when initialBinding is omitted', () => {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-direct',
        source: { kind: 'home', title: null },
        title: 'Direct task',
        status: 'planned',
        links: []
      },
      BOT,
      1000
    )

    const bindings = store.listContextBindings({ itemUid: uid })
    expect(bindings).toHaveLength(2)
    expect(bindings.map((b) => b.role).sort()).toEqual(['current', 'origin'])
    expect(bindings[0]).toMatchObject({
      groupId: null,
      botId: 'bot-1',
      sessionId: 'sess-direct',
      tabId: null,
      tabKind: 'chat',
      state: 'active'
    })
    store.dispose()
  })

  it('atomically cascades all non-closed bindings to closed on done and canceled', () => {
    const store = BotItemsStore.open(':memory:')
    const doneUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-1',
        source: { kind: 'home', title: null },
        title: 'Finish me',
        status: 'working',
        links: [],
        initialBinding: { sessionId: 'sess-1', tabId: 'tab-1', tabKind: 'chat' }
      },
      BOT,
      1000
    ).uid
    store.upsertContextBinding(
      {
        itemUid: doneUid,
        role: 'execution',
        botId: 'bot-1',
        sessionId: 'worker-1',
        tabKind: 'worker'
      },
      1100
    )
    store.detachContextBindings({ tabId: 'tab-1' }, 1200)

    store.close(doneUid, 'done', 'shipped', BOT, undefined, 1500)
    const doneBindings = store.listContextBindings({ itemUid: doneUid })
    expect(doneBindings).toHaveLength(3)
    expect(doneBindings.every((b) => b.state === 'closed' && b.closedAt === 1500)).toBe(true)

    // Canceled via set() also cascades
    const cancelUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-2',
        source: { kind: 'home', title: null },
        title: 'Cancel me',
        status: 'planned',
        links: []
      },
      BOT,
      2000
    ).uid
    store.set(cancelUid, { status: 'canceled', reason: 'duplicate' }, BOT, 2500)
    const cancelBindings = store.listContextBindings({ itemUid: cancelUid })
    expect(cancelBindings.every((b) => b.state === 'closed' && b.closedAt === 2500)).toBe(true)

    // Reopening a closed item does not silently revive closed bindings
    store.set(doneUid, { status: 'working' }, BOT, 3000)
    expect(store.listContextBindings({ itemUid: doneUid }).every((b) => b.state === 'closed')).toBe(
      true
    )
    store.dispose()
  })

  it('records active execution binding when linkStartedWorker receives execution sessionId and preserves item_links', () => {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-1',
        source: { kind: 'home', title: null },
        title: 'Worker task',
        status: 'planned',
        links: []
      },
      BOT,
      1000
    )

    const eventId = store.linkStartedWorker(
      uid,
      'ctx_123',
      { botId: 'bot-1', chatId: 'sess-1' },
      2000,
      { sessionId: 'worker-sess-1', tabId: 'worker-tab-1', tabKind: 'worker' }
    )
    expect(eventId).not.toBeNull()
    expect(store.links(uid)).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'dispatch', ref: 'ctx_123' })])
    )
    const execBindings = store
      .listContextBindings({ itemUid: uid })
      .filter((b) => b.role === 'execution')
    expect(execBindings).toHaveLength(1)
    expect(execBindings[0]).toMatchObject({
      itemUid: uid,
      role: 'execution',
      botId: 'bot-1',
      sessionId: 'worker-sess-1',
      tabId: 'worker-tab-1',
      tabKind: 'worker',
      state: 'active'
    })
    store.dispose()
  })
})
