import { describe, expect, it } from 'vitest'
import { BotItemsStore } from './bot-items-store'
import { BOT_ITEMS_OPS } from './bot-items-ops'

const BOT = { kind: 'bot' as const, botId: 'bot-1', chatId: 'sess-1' }

function openStore(): BotItemsStore {
  return BotItemsStore.open(':memory:')
}

function addItem(store: BotItemsStore, title = 'Task A', chatId = 'sess-1', now = 1000): string {
  return store.add(
    {
      ownerBotId: 'bot-1',
      chatId,
      source: { kind: 'home', title: null },
      title,
      status: 'planned',
      links: []
    },
    BOT,
    now
  ).uid
}

describe('item_context_bindings repository & state machine', () => {
  it('registers context binding ops in BOT_ITEMS_OPS', () => {
    expect(BOT_ITEMS_OPS).toEqual(
      expect.arrayContaining([
        'upsertContextBinding',
        'switchCurrentContextBinding',
        'detachContextBindings',
        'rebindContextBindings',
        'closeContextBindings',
        'listContextBindings'
      ])
    )
  })

  it('upserts idempotently for both non-null and null tabId', () => {
    const store = openStore()
    const uid = addItem(store)

    const first = store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'origin',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'unknown'
      },
      100
    )
    const second = store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'origin',
        groupId: 'grp-1',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'group_room'
      },
      200
    )
    expect(second.id).toBe(first.id)
    expect(second.groupId).toBe('grp-1')
    expect(second.tabKind).toBe('group_room')
    expect(second.state).toBe('active')
    expect(second.updatedAt).toBe(200)

    // Null tabId also deduplicates via tab_key
    const n1 = store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'execution',
        botId: 'bot-1',
        sessionId: 'worker-1',
        tabId: null,
        tabKind: 'worker'
      },
      300
    )
    const n2 = store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'execution',
        botId: 'bot-1',
        sessionId: 'worker-1',
        tabId: null,
        tabKind: 'unknown'
      },
      400
    )
    expect(n2.id).toBe(n1.id)
    expect(n2.tabKind).toBe('worker')
    expect(store.listContextBindings({ itemUid: uid, sessionId: 'worker-1' })).toHaveLength(1)
    expect(store.listContextBindings({ itemUid: uid, tabId: 't1' })).toHaveLength(1)
    store.dispose()
  })

  it('atomically switches current binding without touching origin or execution bindings', () => {
    const store = openStore()
    const uid = addItem(store)

    store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'origin',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )
    store.upsertContextBinding(
      { itemUid: uid, role: 'execution', botId: 'bot-1', sessionId: 'w1', tabKind: 'worker' },
      100
    )
    store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'current',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )

    const switched = store.switchCurrentContextBinding(
      { itemUid: uid, botId: 'bot-1', sessionId: 's2', tabId: 't2', tabKind: 'terminal' },
      250
    )
    expect(switched.role).toBe('current')
    expect(switched.sessionId).toBe('s2')
    expect(switched.tabId).toBe('t2')
    expect(switched.state).toBe('active')

    const all = store.listContextBindings({ itemUid: uid })
    const oldCurrent = all.find((b) => b.role === 'current' && b.sessionId === 's1')
    expect(oldCurrent?.state).toBe('detached')
    expect(oldCurrent?.detachedAt).toBe(250)
    expect(all.find((b) => b.role === 'origin')?.state).toBe('active')
    expect(all.find((b) => b.role === 'execution')?.state).toBe('active')
    store.dispose()
  })

  it('detaches by tabId, sessionId, or groupId without closing item and requires non-empty filter', () => {
    const store = openStore()
    const uid = addItem(store)

    store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'current',
        groupId: 'g1',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'group_room'
      },
      100
    )
    expect(store.detachContextBindings({}, 150)).toBe(0)
    expect(store.detachContextBindings({ tabId: 't1' }, 200)).toBe(1)
    expect(store.get(uid)?.status).toBe('planned')
    expect(store.listContextBindings({ itemUid: uid, tabId: 't1' })[0]).toMatchObject({
      state: 'detached',
      detachedAt: 200
    })

    // Re-activate and detach by groupId
    store.rebindContextBindings({ tabId: 't1' }, 250)
    expect(store.detachContextBindings({ groupId: 'g1' }, 300)).toBe(1)
    expect(store.listContextBindings({ itemUid: uid, groupId: 'g1' })[0]?.state).toBe('detached')
    store.dispose()
  })

  it('rebinds only detached bindings for open items, never reviving closed bindings or closed items', () => {
    const store = openStore()
    const openUid = addItem(store, 'Open Item')
    const closedUid = addItem(store, 'Closed Item')

    store.upsertContextBinding(
      {
        itemUid: openUid,
        role: 'current',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )
    store.upsertContextBinding(
      {
        itemUid: closedUid,
        role: 'current',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )

    store.detachContextBindings({ tabId: 't1' }, 200)
    store.close(closedUid, 'done', 'finished', BOT, undefined, 210)
    store.closeContextBindings(closedUid, 210)

    const rebound = store.rebindContextBindings({ tabId: 't1' }, 300)
    expect(rebound).toBe(1)

    const openBinding = store.listContextBindings({ itemUid: openUid, tabId: 't1' })[0]
    const closedBinding = store.listContextBindings({ itemUid: closedUid, tabId: 't1' })[0]
    expect(openBinding?.state).toBe('active')
    expect(openBinding?.detachedAt).toBeNull()
    expect(closedBinding?.state).toBe('closed')
    expect(closedBinding?.closedAt).toBe(210)
    store.dispose()
  })

  it('closes all non-closed bindings for an item and leaves already-closed bindings untouched', () => {
    const store = openStore()
    const uid = addItem(store)

    store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'origin',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )
    store.upsertContextBinding(
      {
        itemUid: uid,
        role: 'current',
        botId: 'bot-1',
        sessionId: 's1',
        tabId: 't1',
        tabKind: 'chat'
      },
      100
    )
    store.detachContextBindings({ tabId: 't1' }, 150)

    expect(store.closeContextBindings(uid, 200)).toBe(4)
    expect(store.closeContextBindings(uid, 300)).toBe(0)
    const rows = store.listContextBindings({ itemUid: uid })
    expect(rows.every((r) => r.state === 'closed' && r.closedAt === 200)).toBe(true)
    store.dispose()
  })
})
