import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { botWorkStoreFile } from './bot-work-ops'
import {
  BOT_WORK_CLOSED_RETENTION_MS,
  BOT_WORK_PRUNE_BATCH_LIMIT,
  BotWorkStore,
  type BotWorkBind
} from './bot-work-store'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'

const THREAD = { source: 'slack', externalId: 'T1:C1:1.0' } as const

function bind(overrides: Partial<BotWorkBind> = {}): BotWorkBind {
  return {
    botId: 'bot-1',
    address: THREAD,
    taskId: 'task-1',
    dispatchId: 'dispatch-1',
    host: 'local',
    ...overrides
  }
}

describe('BotWorkStore', () => {
  const dirs: string[] = []
  const stores: BotWorkStore[] = []
  const openStore = (path: string): BotWorkStore => {
    const store = BotWorkStore.open(path)
    stores.push(store)
    return store
  }
  afterEach(() => {
    vi.useRealTimers()
    for (const store of stores.splice(0)) {
      store.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps one live row per address and numbers each new one', () => {
    const store = BotWorkStore.open(':memory:')
    const first = store.bind(bind())
    expect(first?.generation).toBe(1)
    expect(store.bind(bind({ dispatchId: 'dispatch-2' }))).toBeNull()
    expect(store.live('bot-1', THREAD)?.dispatchId).toBe('dispatch-1')

    expect(first && store.close(first, 'stopped')).toBe(true)
    const second = store.bind(bind({ dispatchId: 'dispatch-2' }))
    expect(second?.generation).toBe(2)
    expect(store.live('bot-1', THREAD)?.rowId).toBe(second?.rowId)
  })

  it('closes by compare-and-swap, so a stale ref never closes a newer row', () => {
    const store = BotWorkStore.open(':memory:')
    const first = store.bind(bind())!
    expect(store.close(first, 'stopped')).toBe(true)
    expect(store.close(first, 'task_gone')).toBe(false)
    const second = store.bind(bind())!
    expect(store.close({ rowId: second.rowId, generation: first.generation }, 'stopped')).toBe(
      false
    )
    expect(store.live('bot-1', THREAD)?.rowId).toBe(second.rowId)
  })

  it('replaces the current row without closing it, and refuses a stale replacement', () => {
    const store = BotWorkStore.open(':memory:')
    const first = store.bind(bind())!
    const next = store.replace(first, bind({ dispatchId: 'dispatch-2' }))
    expect(next?.generation).toBe(2)
    expect(store.replace(first, bind({ dispatchId: 'dispatch-3' }))).toBeNull()
    expect(store.addressRows('bot-1', THREAD).map((row) => [row.dispatchId, row.current])).toEqual([
      ['dispatch-2', true],
      ['dispatch-1', false]
    ])
    expect(store.isOpen(first)).toBe(true)
    expect(store.live('bot-1', THREAD)?.rowId).toBe(next?.rowId)
  })

  it('leaves the old row live when Orca dies between the close and the new row', () => {
    const store = BotWorkStore.open(':memory:')
    const first = store.bind(bind())!
    store.bind = () => {
      throw new Error('killed')
    }
    expect(() => store.replace(first, bind({ dispatchId: 'dispatch-2' }))).toThrow('killed')
    expect(store.live('bot-1', THREAD)?.rowId).toBe(first.rowId)
  })

  it('hides expired work even if an older build already pruned its reset marker', () => {
    const store = openStore(':memory:')
    const now = Date.parse('2026-06-01T12:00:00.000Z')
    vi.useFakeTimers({ toFake: ['Date'], now })
    const old = store.makeCurrent(bind(), 1)!
    store.close(old, 'stopped', now - BOT_WORK_CLOSED_RETENTION_MS - 1)
    const fresh = store.makeCurrent(bind({ dispatchId: 'recent' }), now)!
    store.close(fresh, 'stopped', now - BOT_WORK_CLOSED_RETENTION_MS)
    expect(store.recentClosedRows('bot-1').map((row) => row.dispatchId)).toEqual(['recent'])
    expect(store.pruneClosed(now)).toBe(1)
  })

  it('hides closed work tied with a legacy reset even when only an older generation was live', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 100 })
    const store = openStore(':memory:')
    const old = store.makeCurrent(bind(), 1)!
    const newer = store.makeCurrent(bind({ dispatchId: 'closed' }), 2)!
    store.close(newer, 'stopped', 3)
    store.close(old, 'owner_reset', 3)
    const later = store.makeCurrent(bind({ dispatchId: 'fresh' }), 4)!
    store.close(later, 'stopped', 5)
    expect(store.recentClosedRows('bot-1').map((row) => row.dispatchId)).toEqual(['fresh'])
  })

  it('does not reveal hidden closed work when a prune batch ends at a legacy reset', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 100 })
    const store = openStore(':memory:')
    const old = store.makeCurrent(bind(), 1)!
    const newer = store.makeCurrent(bind({ dispatchId: 'closed' }), 2)!
    store.close(newer, 'stopped', 3)
    store.close(old, 'owner_reset', 3)
    expect(store.recentClosedRows('bot-1')).toEqual([])
    expect(store.pruneClosed(10, 0, 1)).toBe(1)
    expect(store.recentClosedRows('bot-1')).toEqual([])
  })

  it('accepts a fresh registration even if its reset row expires between capture and bind', () => {
    const store = openStore(':memory:')
    store.makeCurrent(bind(), 1)
    expect(store.forgetAddress('bot-1', THREAD, 2)).toBe(true)
    const expectedResetToken = store.resetToken('bot-1', THREAD)
    expect(store.pruneClosed(10, 0)).toBe(1)
    expect(store.makeCurrent(bind({ dispatchId: 'fresh', expectedResetToken }))).not.toBeNull()
  })

  it('blocks an older registration even if reset and cleanup remove the last closed row', () => {
    const store = openStore(':memory:')
    const row = store.makeCurrent(bind(), 1)!
    store.close(row, 'stopped', 2)
    const expectedResetToken = store.resetToken('bot-1', THREAD)
    expect(store.forgetAddress('bot-1', THREAD, 9)).toBe(true)
    expect(store.pruneClosed(10, 0)).toBe(1)
    expect(store.makeCurrent(bind({ dispatchId: 'late', expectedResetToken }))).toBeNull()
  })

  it('keeps rows across a reopen of the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-'))
    dirs.push(dir)
    const path = botWorkStoreFile(dir)
    const first = BotWorkStore.open(path)
    first.bind(bind())
    first.dispose()
    const reopened = openStore(path)
    expect(reopened.live('bot-1', THREAD)?.generation).toBe(1)
    expect(reopened.bind(bind())).toBeNull()
  })

  it('opens a file an earlier build wrote, before current rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-'))
    dirs.push(dir)
    const path = botWorkStoreFile(dir)
    const old = new SyncDatabase(path)
    old.exec(`
      CREATE TABLE bot_work (
        id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, source TEXT NOT NULL, external_id TEXT NOT NULL,
        generation INTEGER NOT NULL, task_id TEXT NOT NULL, dispatch_id TEXT NOT NULL,
        host TEXT NOT NULL, pr_watch INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL,
        closed_at INTEGER, close_reason TEXT, UNIQUE (bot_id, source, external_id, generation));
      CREATE UNIQUE INDEX bot_work_live_address
        ON bot_work (bot_id, source, external_id) WHERE closed_at IS NULL;
      INSERT INTO bot_work (id, bot_id, source, external_id, generation, task_id, dispatch_id, host, created_at)
        VALUES ('old-row', 'bot-1', 'slack', '${THREAD.externalId}', 1, 'task-1', 'dispatch-1', 'local', 1);
    `)
    old.close()

    const store = openStore(path)
    const row = store.live('bot-1', THREAD)
    expect(row).toMatchObject({ rowId: 'old-row', current: true })
    expect(store.bind(bind({ dispatchId: 'dispatch-2' }))).toBeNull()
    // The old index is gone: a replaced row stays live beside the new current one.
    expect(row && store.replace(row, bind({ dispatchId: 'dispatch-2' }))).toMatchObject({
      generation: 2,
      current: true
    })
    expect(store.addressRows('bot-1', THREAD)).toHaveLength(2)
  })

  it('keeps addresses of different bots and places apart', () => {
    const store = BotWorkStore.open(':memory:')
    expect(store.bind(bind())).not.toBeNull()
    expect(store.bind(bind({ botId: 'bot-2' }))).not.toBeNull()
    expect(store.bind(bind({ address: { source: 'linear', externalId: 'ENG-1' } }))).not.toBeNull()
    expect(store.liveRows()).toHaveLength(3)
    expect(store.liveRows('bot-2')).toHaveLength(1)
  })

  it('matches isOpen and close semantics exactly in isOpenBatch and closeBatch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-batch-'))
    dirs.push(dir)
    const path = botWorkStoreFile(dir)
    const store = openStore(path)
    const first = store.bind(bind({ dispatchId: 'd-1' }))!
    const second = store.replace(first, bind({ dispatchId: 'd-2' }))!
    const third = store.bind(
      bind({ address: { source: 'linear', externalId: 'ENG-2' }, dispatchId: 'd-3' })
    )!

    // Insert a row with an unknown future source to verify isOpenBatch skips it just like isOpen.
    const raw = new SyncDatabase(path)
    raw.exec(
      `INSERT INTO bot_work (id, bot_id, source, external_id, generation, task_id, dispatch_id,
         host, created_at) VALUES ('future-row', 'bot-1', 'later-source', 'x', 1, 't', 'd', 'local', 1)`
    )
    raw.close()

    expect(store.isOpenBatch([])).toEqual([])
    expect(store.closeBatch([])).toBe(0)

    const refs = [
      first,
      second,
      { rowId: second.rowId, generation: 99 },
      third,
      { rowId: 'missing', generation: 1 },
      { rowId: 'future-row', generation: 1 }
    ]
    expect(store.isOpenBatch(refs)).toEqual(refs.map((ref) => store.isOpen(ref)))
    expect(store.isOpenBatch(refs)).toEqual([true, true, false, true, false, false])

    // Batch close closes only matching open generations and leaves already-closed/stale untouched.
    const closedCount = store.closeBatch([
      { ref: first, reason: 'stopped' },
      { ref: { rowId: second.rowId, generation: 99 }, reason: 'task_gone' },
      { ref: third, reason: 'workspace_gone' }
    ])
    expect(closedCount).toBe(2)
    expect(store.isOpenBatch(refs)).toEqual(refs.map((ref) => store.isOpen(ref)))
    expect(store.isOpenBatch(refs)).toEqual([false, true, false, false, false, false])

    // Re-closing already closed rows is a compare-and-swap no-op.
    expect(
      store.closeBatch([
        { ref: first, reason: 'owner_reset' },
        { ref: third, reason: 'owner_reset' }
      ])
    ).toBe(0)
  })

  it('prunes old closed rows via idx_bot_work_closed_at in bounded batches and drains under continuous worker reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-prune-'))
    dirs.push(dir)
    const path = botWorkStoreFile(dir)
    const store = openStore(path)
    const now = Date.parse('2026-06-01T12:00:00.000Z')
    const oldAt = now - BOT_WORK_CLOSED_RETENTION_MS - 60_000
    const recentAt = now - BOT_WORK_CLOSED_RETENTION_MS + 10 * 60_000
    const add = (id: string, at: number) =>
      store.bind(
        bind({ address: { source: 'slack', externalId: `T1:C1:${id}` }, dispatchId: id }),
        at
      )!

    for (let i = 0; i < 5; i += 1) {
      store.close(add(`old-${i}`, oldAt - 10_000), 'stopped', oldAt - (5 - i) * 1_000)
    }
    const recent = add('recent', recentAt - 10_000)
    store.close(recent, 'stopped', recentAt)
    const live = add('live', oldAt - 10_000)

    expect(
      [2, 2, 2, 2].map((n) => store.pruneClosed(now, BOT_WORK_CLOSED_RETENTION_MS, n))
    ).toEqual([2, 2, 1, 0])
    expect(store.live('bot-1', { source: 'slack', externalId: 'T1:C1:live' })?.rowId).toBe(
      live.rowId
    )

    const raw = new SyncDatabase(path)
    const plan = raw
      .prepare(
        'EXPLAIN QUERY PLAN SELECT rowid FROM bot_work WHERE closed_at IS NOT NULL AND closed_at < ? ORDER BY closed_at ASC LIMIT ?'
      )
      .all(now - BOT_WORK_CLOSED_RETENTION_MS, 256)
    expect(plan.some((r) => String(r.detail).includes('idx_bot_work_closed_at'))).toBe(true)

    raw.exec('BEGIN IMMEDIATE')
    const insert = raw.prepare(
      `INSERT INTO bot_work (id, bot_id, source, external_id, generation, task_id, dispatch_id, host, created_at, closed_at, close_reason)
       VALUES (?, 'bot-1', 'slack', ?, 1, 't', ?, 'local', ?, ?, 'stopped')`
    )
    for (let i = 0; i < BOT_WORK_PRUNE_BATCH_LIMIT * 2 + 10; i += 1) {
      insert.run(`exp-${i}`, `T1:C1:exp-${i}`, `d-exp-${i}`, oldAt - 1_000, oldAt + i)
    }
    raw.exec('COMMIT')

    const pruneSpy = vi.spyOn(BotWorkStore.prototype, 'pruneClosed')
    pruneSpy.mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY')
    })
    try {
      const readAt = (t: number) =>
        handleBotsDbRequest({ id: t, store: 'work', path, op: 'liveRows', args: ['bot-1'] }, t).ok
      for (let s = 0; s < 5; s += 1) {
        expect(readAt(now - 60_000 + s * 10_000)).toBe(true)
      }
      expect(pruneSpy).toHaveBeenCalledTimes(1)
      for (let step = 0; step <= 12; step += 1) {
        expect(readAt(now + step * 10_000)).toBe(true)
      }
      expect(pruneSpy).toHaveBeenCalledTimes(4)
    } finally {
      pruneSpy.mockRestore()
      closeBotsDbStores()
    }

    const remaining = raw
      .prepare('SELECT id FROM bot_work ORDER BY id')
      .all()
      .map((r) => String(r.id))
    raw.close()
    expect(remaining.sort()).toEqual([live.rowId, recent.rowId].sort())
  })
})
