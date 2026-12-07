import { describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'

describe('bot-items schema migration (item_context_bindings)', () => {
  it('creates item_context_bindings table, indexes, and enforces role/state checks and null-safe uniqueness', () => {
    const db = new SyncDatabase(':memory:')
    expect(BOT_ITEMS_MIGRATIONS.length).toBeGreaterThanOrEqual(9)
    expect(migrateBotItems(db)).toBe('current')

    const cols = db.prepare('PRAGMA table_xinfo(item_context_bindings)').all() as {
      name: string
    }[]
    expect(cols.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'id',
        'item_uid',
        'role',
        'group_id',
        'bot_id',
        'session_id',
        'tab_id',
        'tab_key',
        'tab_kind',
        'state',
        'created_at',
        'updated_at',
        'detached_at',
        'closed_at'
      ])
    )

    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'item_context_bindings'"
      )
      .all() as { name: string }[]
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining([
        'uq_item_context_bindings_key',
        'idx_item_context_bindings_item_state',
        'idx_item_context_bindings_tab_state',
        'idx_item_context_bindings_session_state',
        'idx_item_context_bindings_group_state'
      ])
    )

    // Invalid role rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO item_context_bindings
           (item_uid, role, bot_id, session_id, tab_id, tab_kind, state, created_at, updated_at)
           VALUES ('u1', 'invalid', 'b1', 's1', NULL, 'chat', 'active', 1, 1)`
        )
        .run()
    ).toThrow()

    // Invalid state rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO item_context_bindings
           (item_uid, role, bot_id, session_id, tab_id, tab_kind, state, created_at, updated_at)
           VALUES ('u1', 'origin', 'b1', 's1', NULL, 'chat', 'bogus', 1, 1)`
        )
        .run()
    ).toThrow()

    // Null tab_id uniqueness enforced via tab_key
    const ins = db.prepare(
      `INSERT INTO item_context_bindings
       (item_uid, role, bot_id, session_id, tab_id, tab_kind, state, created_at, updated_at)
       VALUES ('u1', 'origin', 'b1', 's1', NULL, 'chat', 'active', 1, 1)`
    )
    ins.run()
    expect(() => ins.run()).toThrow()
    db.close()
  })
})
