import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { recoverBotWorkerStart } from './bot-work-start'
import { botWorkStoreFile } from './bot-work-ops'
import {
  BOT_WORK_CLOSED_RETENTION_MS,
  BOT_WORK_PRUNE_BATCH_LIMIT,
  BotWorkStore,
  type BotWorkBind
} from './bot-work-store'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'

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
    for (const store of stores.splice(0)) {
      store.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('restores a lost start only to the saved connector thread for that request', async () => {
    const store = openStore(':memory:')
    const saved = JSON.stringify({
      requestKey: 'original',
      startedAt: 100,
      turn: { botId: 'bot-1', address: THREAD }
    })
    const start = { taskId: 'task-1', dispatchId: 'remote', host: 'peer' }
    const recover = (key: string) =>
      recoverBotWorkerStart(
        {
          async started(turn, attempt) {
            store.makeCurrent({ ...turn, ...attempt }, 300)
          }
        },
        saved,
        key,
        start
      )
    await recover('superseded')
    expect(store.live('bot-1', THREAD)).toBeNull()
    await recover('original')
    await recover('original')
    expect(store.addressRows('bot-1', THREAD)).toMatchObject([
      { dispatchId: 'remote', current: true, createdAt: 100 }
    ])
  })

  it('recovers a lost receipt without stealing a newer worker’s follow-ups or reopening closed work', () => {
    const store = openStore(':memory:')
    store.makeCurrent(bind({ dispatchId: 'newer' }), 200)
    const restored = store.makeCurrent(bind({ recoveredAtStart: 100 }), 300)
    expect(restored).toMatchObject({ current: false, createdAt: 100 })
    expect(store.live('bot-1', THREAD)?.dispatchId).toBe('newer')
    expect(restored && store.close(restored, 'stopped')).toBe(true)
    expect(store.makeCurrent(bind({ recoveredAtStart: 100 }), 400)).toBeNull()
    expect(store.addressRows('bot-1', THREAD)).toHaveLength(1)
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

  it('leaves the old row live when Orca dies between the close and the new row', () => {
    const store = BotWorkStore.open(':memory:')
    const first = store.bind(bind())!
    store.bind = () => {
      throw new Error('killed')
    }
    expect(() => store.replace(first, bind({ dispatchId: 'dispatch-2' }))).toThrow('killed')
    expect(store.live('bot-1', THREAD)?.rowId).toBe(first.rowId)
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
