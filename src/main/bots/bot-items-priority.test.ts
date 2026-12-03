import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema } from '../sqlite/sqlite-schema-write-floor'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' }

describe('bot items priority', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  it('migrates a v4 database without breaking existing items or raising the write floor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-priority-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')

    // Build a v4 file (before priority existed) with one existing item.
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

      const ownerResult = store.ownerPriority(
        { uids: ['legacy-1'], priority: 'urgent' },
        { kind: 'owner' },
        2000
      )
      expect(ownerResult.items[0]?.eventId).not.toBeNull()
      expect(store.get('legacy-1')?.priority).toBe('urgent')
    } finally {
      store.dispose()
    }

    // Check write floor stayed at 4 (so an older v4 build stays writable) and CHECK rejects bogus values.
    const raw = new SyncDatabase(path)
    try {
      expect(raw.pragma('user_version', { simple: true })).toBe(5)
      expect(
        raw.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
      ).toBe(4)
      expect(() =>
        raw.prepare("UPDATE items SET priority = 'critical' WHERE uid = 'legacy-1'").run()
      ).toThrow(/CHECK constraint failed/i)
    } finally {
      raw.close()
    }
  })

  it('round-trips add, set, clear, and ownerPriority without queueing noisy bot wake mail', () => {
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

      // Owner sets priority from the panel: records edited event, queues ZERO bot mail.
      const ownerSet = store.ownerPriority(
        { uids: [added.uid], priority: 'medium' },
        { kind: 'owner' },
        1400
      )
      expect(ownerSet.items[0]?.eventId).not.toBeNull()
      expect(store.get(added.uid)?.priority).toBe('medium')
      expect(store.owedMail(0).mails).toEqual([])

      // Idempotent owner write emits no duplicate event.
      expect(
        store.ownerPriority({ uids: [added.uid], priority: 'medium' }, { kind: 'owner' }, 1500)
      ).toEqual({ items: [{ uid: added.uid, eventId: null }] })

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
})
