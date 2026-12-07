import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group-record-schema'
import { BotItemsStore } from './bot-items-store'
import { buildGroupSessionMap } from './bot-item-context-backfill'

const BOT = { kind: 'bot' as const, botId: 'bot-1', chatId: 'sess-1' }

function makeGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp-1',
    name: 'Engineering',
    hostId: 'local',
    revision: 1,
    folder: 'grp-1',
    folderWorkspaceId: 'ws-grp-1',
    createdAt: 100,
    members: [{ botId: 'bot-1', sessionId: 'bot-group-member-active' }],
    formerSessionIds: ['bot-group-member-former'],
    threads: [
      {
        id: 'thr-1',
        createdAt: 110,
        members: [{ botId: 'bot-1', sessionId: 'bot-group-member-thread' }],
        formerSessionIds: ['bot-group-member-thread-former']
      }
    ],
    replyMode: { kind: 'mentions' },
    ...overrides
  }
}

describe('item_context_bindings idempotent origin backfill', () => {
  it('builds sessionId -> groupId map across members, formerSessionIds, and thread rooms', () => {
    const map = buildGroupSessionMap([makeGroup()])
    expect(map).toEqual({
      'bot-group-member-active': 'grp-1',
      'bot-group-member-former': 'grp-1',
      'bot-group-member-thread': 'grp-1',
      'bot-group-member-thread-former': 'grp-1'
    })
  })

  it('backfills open group items, former/thread group items, closed items, and direct chats idempotently', () => {
    const store = BotItemsStore.open(':memory:')
    const groupMap = buildGroupSessionMap([makeGroup()])

    const openGroupUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'bot-group-member-active',
        source: { kind: 'chat', title: null },
        title: 'Group task',
        status: 'planned',
        links: []
      },
      BOT,
      1000
    ).uid

    const formerGroupUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'bot-group-member-former',
        source: { kind: 'chat', title: null },
        title: 'Former group task',
        status: 'working',
        links: []
      },
      BOT,
      1100
    ).uid

    const threadGroupUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'bot-group-member-thread',
        source: { kind: 'chat', title: null },
        title: 'Thread group task',
        status: 'planned',
        links: []
      },
      BOT,
      1200
    ).uid

    const closedUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'direct-chat-1',
        source: { kind: 'home', title: null },
        title: 'Closed task',
        status: 'planned',
        links: []
      },
      BOT,
      1300
    ).uid
    store.close(closedUid, 'done', 'all done', BOT, undefined, 1400)

    const directUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'direct-chat-2',
        source: { kind: 'home', title: null },
        title: 'Direct task',
        status: 'planned',
        links: []
      },
      BOT,
      1500
    ).uid

    const firstCount = store.backfillOriginContextBindings(groupMap, 2000)
    expect(firstCount).toBe(5)

    // Re-running backfill is a strict no-op (0 inserted, no duplicates)
    expect(store.backfillOriginContextBindings(groupMap, 2500)).toBe(0)

    expect(store.listContextBindings({ itemUid: openGroupUid })).toMatchObject([
      {
        itemUid: openGroupUid,
        role: 'origin',
        groupId: 'grp-1',
        botId: 'bot-1',
        sessionId: 'bot-group-member-active',
        tabId: null,
        tabKind: 'group_room',
        state: 'active'
      }
    ])

    expect(store.listContextBindings({ itemUid: formerGroupUid })[0]).toMatchObject({
      groupId: 'grp-1',
      tabKind: 'group_room',
      state: 'active'
    })

    expect(store.listContextBindings({ itemUid: threadGroupUid })[0]).toMatchObject({
      groupId: 'grp-1',
      tabKind: 'group_room',
      state: 'active'
    })

    expect(store.listContextBindings({ itemUid: closedUid })[0]).toMatchObject({
      groupId: null,
      tabKind: 'chat',
      state: 'closed',
      closedAt: 1400
    })

    expect(store.listContextBindings({ itemUid: directUid })[0]).toMatchObject({
      groupId: null,
      tabKind: 'chat',
      state: 'active',
      closedAt: null
    })

    store.dispose()
  })
})
