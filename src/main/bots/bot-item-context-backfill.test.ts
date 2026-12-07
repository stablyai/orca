import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group-record-schema'
import SyncDatabase from '../sqlite/sync-database'
import { migrateBotItems } from './bot-items-schema'
import { backfillOriginContextBindings, buildGroupSessionMap } from './bot-item-context-backfill'
import { listItemContextBindings } from './bot-item-context-bindings'

function insertLegacyItem(
  db: SyncDatabase,
  row: {
    uid: string
    number: number
    ownerBotId: string
    chatId: string
    status: string
    createdAt: number
    updatedAt: number
    closedAt?: number | null
  }
): void {
  db.prepare(
    `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status,
       version, last_event_id, last_activity_at, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, '{"kind":"chat","title":null}', 'Legacy', ?, 0, 0, ?, ?, ?, ?)`
  ).run(
    row.uid,
    row.number,
    row.ownerBotId,
    row.chatId,
    row.status,
    row.updatedAt,
    row.createdAt,
    row.updatedAt,
    row.closedAt ?? null
  )
}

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
    const db = new SyncDatabase(':memory:')
    migrateBotItems(db)
    const groupMap = buildGroupSessionMap([makeGroup()])

    const openGroupUid = 'item-open-group'
    insertLegacyItem(db, {
      uid: openGroupUid,
      number: 1,
      ownerBotId: 'bot-1',
      chatId: 'bot-group-member-active',
      status: 'planned',
      createdAt: 1000,
      updatedAt: 1000
    })

    const formerGroupUid = 'item-former-group'
    insertLegacyItem(db, {
      uid: formerGroupUid,
      number: 2,
      ownerBotId: 'bot-1',
      chatId: 'bot-group-member-former',
      status: 'working',
      createdAt: 1100,
      updatedAt: 1100
    })

    const threadGroupUid = 'item-thread-group'
    insertLegacyItem(db, {
      uid: threadGroupUid,
      number: 3,
      ownerBotId: 'bot-1',
      chatId: 'bot-group-member-thread',
      status: 'planned',
      createdAt: 1200,
      updatedAt: 1200
    })

    const closedUid = 'item-closed'
    insertLegacyItem(db, {
      uid: closedUid,
      number: 4,
      ownerBotId: 'bot-1',
      chatId: 'direct-chat-1',
      status: 'done',
      createdAt: 1300,
      updatedAt: 1400,
      closedAt: 1400
    })

    const directUid = 'item-direct'
    insertLegacyItem(db, {
      uid: directUid,
      number: 5,
      ownerBotId: 'bot-1',
      chatId: 'direct-chat-2',
      status: 'planned',
      createdAt: 1500,
      updatedAt: 1500
    })

    const firstCount = backfillOriginContextBindings(db, groupMap, 2000)
    expect(firstCount).toBe(5)

    // Re-running backfill is a strict no-op (0 inserted, no duplicates)
    expect(backfillOriginContextBindings(db, groupMap, 2500)).toBe(0)

    expect(listItemContextBindings(db, { itemUid: openGroupUid })).toMatchObject([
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

    expect(listItemContextBindings(db, { itemUid: formerGroupUid })[0]).toMatchObject({
      groupId: 'grp-1',
      tabKind: 'group_room',
      state: 'active'
    })

    expect(listItemContextBindings(db, { itemUid: threadGroupUid })[0]).toMatchObject({
      groupId: 'grp-1',
      tabKind: 'group_room',
      state: 'active'
    })

    expect(listItemContextBindings(db, { itemUid: closedUid })[0]).toMatchObject({
      groupId: null,
      tabKind: 'chat',
      state: 'closed',
      closedAt: 1400
    })

    expect(listItemContextBindings(db, { itemUid: directUid })[0]).toMatchObject({
      groupId: null,
      tabKind: 'chat',
      state: 'active',
      closedAt: null
    })

    db.close()
  })
})
