import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema } from '../sqlite/sqlite-schema-write-floor'
import { botItemEventId } from '../../shared/bots/bot-items'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { eventViewOf } from './bot-items-rows'
import { BOT_ITEMS_OWNER_METHODS } from '../runtime/rpc/methods/bots-items-owner-methods'
import type { RpcContext } from '../runtime/rpc/core'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' }

describe('bot items priority', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  it('migrates a v4 database without raising the write floor and validates future writes via triggers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-priority-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')

    const legacyDb = new SyncDatabase(path)
    try {
      expect(migrateSqliteSchema(legacyDb, BOT_ITEMS_MIGRATIONS.slice(0, 4))).toBe('current')
      legacyDb
        .prepare(
          `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title,
             description, done_means, status, version, last_event_id, last_activity_at,
             created_at, updated_at)
           VALUES ('legacy-1', 1, 'bot-a', 'chat-home', '{"kind":"home","title":null}', NULL,
             'Legacy item', NULL, NULL, 'working', 1, 1, 1000, 1000, 1000)`
        )
        .run()
    } finally {
      legacyDb.close()
    }

    const store = BotItemsStore.open(path)
    try {
      expect(store.readOnly).toBe(false)
      expect(store.get('legacy-1')?.priority).toBeNull()

      const ownerResult = store.set('legacy-1', { priority: 'urgent' }, { kind: 'owner' }, 2000)
      expect(ownerResult.eventId).not.toBeNull()
      expect(store.get('legacy-1')?.priority).toBe('urgent')
      expect(store.get('legacy-1')?.lastNonPriorityEventId).toBe(1)
    } finally {
      store.dispose()
    }

    const raw = new SyncDatabase(path)
    try {
      expect(raw.pragma('user_version', { simple: true })).toBe(5)
      expect(
        raw.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
      ).toBe(4)
      // Older v4 build writing a title edit (without priorityOnly) still advances the visibility cursor.
      const v4Edit = raw
        .prepare(
          `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
           VALUES ('legacy-1', 'edited', '{"kind":"bot","botId":"bot-a","chatId":"chat-home"}',
             '{"fields":{"title":{"from":"Legacy item","to":"Renamed by v4"}}}', NULL, 2, 3000)`
        )
        .run()
      expect(
        raw
          .prepare("SELECT last_non_priority_event_id AS v FROM items WHERE uid = 'legacy-1'")
          .get()?.v
      ).toBe(Number(v4Edit.lastInsertRowid))
      expect(() =>
        raw.prepare("UPDATE items SET priority = 'critical' WHERE uid = 'legacy-1'").run()
      ).toThrow(/CHECK constraint failed/i)
      expect(() =>
        raw
          .prepare(
            `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title,
               description, done_means, status, priority, version, last_event_id, last_activity_at,
               created_at, updated_at)
             VALUES ('bad-1', 2, 'bot-a', 'chat-home', '{"kind":"home","title":null}', NULL,
               'Bad priority', NULL, NULL, 'working', 'critical', 1, 1, 1000, 1000, 1000)`
          )
          .run()
      ).toThrow(/CHECK constraint failed/i)
    } finally {
      raw.close()
    }
  })

  it('round-trips add, set, clear, and owner priority edits without queueing noisy bot wake mail', () => {
    const store = BotItemsStore.open(':memory:')
    try {
      const added = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Ship priority',
          status: 'working',
          priority: 'high',
          links: []
        },
        BOT,
        1000
      )
      expect(store.get(added.uid)?.priority).toBe('high')

      // No-op set when priority is unchanged.
      expect(store.set(added.uid, { priority: 'high' }, BOT, 1100)).toEqual({
        uid: added.uid,
        eventId: null,
        unchanged: true
      })

      // Bot changes priority to urgent, then clears it.
      const raised = store.set(added.uid, { priority: 'urgent' }, BOT, 1200)
      expect(raised.eventId).not.toBeNull()
      expect(store.get(added.uid)?.priority).toBe('urgent')

      const cleared = store.set(added.uid, { priority: null }, BOT, 1300)
      expect(cleared.eventId).not.toBeNull()
      expect(store.get(added.uid)?.priority).toBeNull()

      // Owner sets priority: records edited event, queues ZERO bot mail, refuses non-priority fields.
      expect(() =>
        store.set(added.uid, { title: 'Nope', priority: 'medium' }, { kind: 'owner' }, 1350)
      ).toThrow(/Owner set only changes priority/)

      const ownerSet = store.set(added.uid, { priority: 'medium' }, { kind: 'owner' }, 1400)
      expect(ownerSet.eventId).not.toBeNull()
      expect(store.get(added.uid)?.priority).toBe('medium')
      expect(store.owedMail(0).mails).toEqual([])

      // Idempotent owner write emits no duplicate event.
      expect(store.set(added.uid, { priority: 'medium' }, { kind: 'owner' }, 1500)).toEqual({
        uid: added.uid,
        eventId: null,
        unchanged: true
      })

      const events = store.events(added.uid, 0, 20)
      expect(events.map((event) => [event.kind, event.actor.kind, event.data.fields])).toEqual([
        ['made', 'bot', undefined],
        ['edited', 'bot', { priority: { from: 'high', to: 'urgent' } }],
        ['edited', 'bot', { priority: { from: 'urgent', to: null } }],
        ['edited', 'owner', { priority: { from: null, to: 'medium' } }]
      ])
    } finally {
      store.dispose()
    }
  })

  it('publishes only changed items in bots.items.owner.priority and skips unchanged requests', async () => {
    const store = BotItemsStore.open(':memory:')
    const priorityMethod = BOT_ITEMS_OWNER_METHODS.find(
      (method) => method.name === 'bots.items.owner.priority'
    )!
    const changed = vi.fn()
    const rawContext = {
      runtime: {
        bots: { assertEnabled: () => {} },
        botItems: {
          store: () => ({
            get: async (uid: string) => store.get(uid),
            byNumber: async (number: number) => store.byNumber(number),
            set: async (
              uid: string,
              changes: Parameters<BotItemsStore['set']>[1],
              actor: Parameters<BotItemsStore['set']>[2]
            ) => store.set(uid, changes, actor)
          }),
          changed
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only bots.assertEnabled and botItems.store/changed.
    const context = rawContext as unknown as RpcContext

    try {
      const a = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Already urgent',
          status: 'working',
          priority: 'urgent',
          links: []
        },
        BOT,
        1000
      )
      const b = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Needs raising',
          status: 'working',
          priority: 'low',
          links: []
        },
        BOT,
        1000
      )

      // Unchanged request must publish nothing.
      const noop = await priorityMethod.handler({ items: [a.uid], priority: 'urgent' }, context)
      expect(noop).toEqual({ items: [{ uid: a.uid, eventId: null }] })
      expect(changed).not.toHaveBeenCalled()

      // Mixed batch must publish only the actually changed item.
      const mixed = await priorityMethod.handler(
        { items: [a.uid, b.uid], priority: 'urgent' },
        context
      )
      expect(mixed.items[0]).toEqual({ uid: a.uid, eventId: null })
      expect(mixed.items[1]?.eventId).not.toBeNull()
      expect(changed).toHaveBeenCalledTimes(1)
      expect(changed.mock.calls[0]?.[0].map((item: { uid: string }) => item.uid)).toEqual([b.uid])
    } finally {
      store.dispose()
    }
  })

  it('avoids replaying trailing hidden priority edits on repeated older-client refreshes while still delivering later visible events', async () => {
    const store = BotItemsStore.open(':memory:')
    const showMethod = BOT_ITEMS_OWNER_METHODS.find(
      (method) => method.name === 'bots.items.owner.show'
    )!
    const readEvents = vi.fn(async (uid: string, afterId: number, limit: number) =>
      store.events(uid, afterId, limit).map(eventViewOf)
    )
    const readEventsBefore = vi.fn(async (uid: string, beforeId: number, limit: number) =>
      store.eventsBefore(uid, beforeId, limit).map(eventViewOf)
    )
    const rawOlderContext = {
      clientKind: 'mobile' as const,
      clientCapabilities: [],
      runtime: {
        bots: { assertEnabled: () => {} },
        botItems: {
          store: () => ({
            get: async (uid: string) => store.get(uid),
            byNumber: async (number: number) => store.byNumber(number)
          }),
          views: async () => [makeTestBotItem(1)],
          events: readEvents,
          eventsBefore: readEventsBefore
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: show handler reads only these fields.
    const olderContext = rawOlderContext as unknown as RpcContext

    try {
      const added = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Trail check',
          status: 'working',
          links: []
        },
        BOT,
        1000
      )
      const firstVisible = botItemEventId(added.eventId!)

      // Append 100 trailing priority-only edits.
      const cycle = ['urgent', 'high', 'medium', 'low'] as const
      for (let i = 0; i < 100; i++) {
        store.set(added.uid, { priority: cycle[i % 4] }, { kind: 'owner' }, 2000 + i)
      }

      // Initial open (`newest: true`) skips the 100 trailing hidden events and returns the made event.
      const opened = await showMethod.handler({ item: added.uid, newest: true }, olderContext)
      expect(opened.events.map((event) => event.id)).toEqual([firstVisible])

      // Two successive incremental refreshes from the last displayed event perform ZERO event-table reads.
      readEvents.mockClear()
      const refresh1 = await showMethod.handler(
        { item: added.uid, after: firstVisible },
        olderContext
      )
      const refresh2 = await showMethod.handler(
        { item: added.uid, after: firstVisible },
        olderContext
      )
      expect(refresh1).toMatchObject({ events: [] })
      expect('nextCursor' in refresh1 ? refresh1.nextCursor : undefined).toBeUndefined()
      expect(refresh2).toMatchObject({ events: [] })
      expect('nextCursor' in refresh2 ? refresh2.nextCursor : undefined).toBeUndefined()
      expect(readEvents).not.toHaveBeenCalled()

      // Ordinary title edit, mixed title+priority edit, and comment must all advance the visible cursor.
      const titleEdit = store.set(added.uid, { title: 'Trail check v2' }, BOT, 4000)
      const titleEditId = botItemEventId(titleEdit.eventId!)
      expect(store.get(added.uid)?.lastNonPriorityEventId).toBe(titleEdit.eventId)

      const mixedEdit = store.set(
        added.uid,
        { title: 'Trail check v3', priority: 'urgent' },
        BOT,
        4500
      )
      const mixedEditId = botItemEventId(mixedEdit.eventId!)
      expect(store.get(added.uid)?.lastNonPriorityEventId).toBe(mixedEdit.eventId)

      const comment = store.comment(added.uid, 'Follow-up update', BOT, [], 5000)
      const commentId = botItemEventId(comment.eventId!)
      let cursor: string | undefined = firstVisible
      const seen: string[] = []
      while (cursor) {
        const page = await showMethod.handler({ item: added.uid, after: cursor }, olderContext)
        seen.push(...page.events.map((event) => event.id))
        cursor = 'nextCursor' in page ? page.nextCursor : undefined
      }
      expect(seen).toEqual([titleEditId, mixedEditId, commentId])

      // Subsequent refresh from the new cursor performs ZERO event-table reads again.
      readEvents.mockClear()
      const refresh3 = await showMethod.handler({ item: added.uid, after: commentId }, olderContext)
      expect(refresh3).toMatchObject({ events: [] })
      expect('nextCursor' in refresh3 ? refresh3.nextCursor : undefined).toBeUndefined()
      expect(readEvents).not.toHaveBeenCalled()
    } finally {
      store.dispose()
    }
  })
})
