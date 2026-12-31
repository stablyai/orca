import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import {
  chromeTimeToEpochMs,
  firefoxTimeToEpochMs,
  readBrowserHistorySqlite,
  safariTimeToEpochMs
} from './browser-history'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-history-reader-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('foreign SQLite browser history reader', () => {
  it('rejects an unrelated SQLite file that poses as Chromium history through a view', () => {
    const file = join(makeTempDir(), 'History')
    const db = new SyncDatabase(file)
    try {
      db.exec(`CREATE VIEW urls AS SELECT 'https://example.org' AS url, 'Page' AS title,
        1 AS visit_count, 0 AS hidden, 13400000000000000 AS last_visit_time`)
    } finally {
      db.close()
    }
    expect(readBrowserHistorySqlite(file, 'chromium')).toEqual({ status: 'error' })
  })

  it('converts Chromium, Firefox, and Safari timestamps and reads all three schemas', () => {
    const visitMs = Date.UTC(2026, 5, 1)
    const chromeMicros = (BigInt(visitMs) + 11_644_473_600_000n) * 1000n
    expect(chromeTimeToEpochMs(chromeMicros)).toBe(visitMs)
    expect(firefoxTimeToEpochMs(BigInt(visitMs) * 1000n)).toBe(visitMs)
    expect(safariTimeToEpochMs(visitMs / 1000 - 978_307_200)).toBe(visitMs)

    const dir = makeTempDir()

    const futureMs = Date.UTC(2099, 0, 1)
    const chromePath = join(dir, 'History')
    const chromeDb = new SyncDatabase(chromePath)
    chromeDb.exec(`
      CREATE TABLE urls (
        id INTEGER PRIMARY KEY,
        url LONGVARCHAR,
        title LONGVARCHAR,
        visit_count INTEGER NOT NULL,
        hidden INTEGER NOT NULL,
        last_visit_time INTEGER NOT NULL
      );
    `)
    const insertChrome = chromeDb.prepare(
      'INSERT INTO urls (url, title, visit_count, hidden, last_visit_time) VALUES (?, ?, ?, ?, ?)'
    )
    insertChrome.run('https://github.com/orca', 'Orca', 5, 0, chromeMicros)
    insertChrome.run('chrome://settings/', 'Settings', 3, 0, chromeMicros)
    insertChrome.run(
      'https://kagi.com/search?token=secret123&q=hi',
      'Kagi',
      2,
      0,
      chromeMicros - 1000n
    )
    insertChrome.run(
      'https://alice:hunter2@creds.example.com/app',
      'Creds',
      1,
      0,
      chromeMicros - 2000n
    )
    insertChrome.run(
      'https://future.example.com/',
      'Future',
      1,
      0,
      (BigInt(futureMs) + 11_644_473_600_000n) * 1000n
    )
    insertChrome.run('https://zero-ts.example.com/', 'Zero', 1, 0, 0n)
    insertChrome.run('https://hidden.example.com/', 'Hidden', 2, 1, chromeMicros)
    insertChrome.run(
      'https://long-title.example.com/',
      `${'a'.repeat(510)} 🎉${'z'.repeat(20)}`,
      1,
      0,
      chromeMicros - 3000n
    )
    chromeDb.close()

    const chromeResult = readBrowserHistorySqlite(chromePath, 'chromium')
    expect(chromeResult.status).toBe('ok')
    if (chromeResult.status === 'ok') {
      expect(chromeResult.entries).toHaveLength(5)
      expect(chromeResult.skippedCount).toBe(2)
      const byHost = new Map(
        chromeResult.entries.map((entry) => [new URL(entry.url).hostname, entry])
      )
      expect(byHost.get('github.com')).toMatchObject({
        url: 'https://github.com/orca',
        title: 'Orca',
        visitCount: 5,
        lastVisitedAt: visitMs
      })
      expect(byHost.get('kagi.com')?.url).not.toContain('secret123')
      expect(byHost.get('creds.example.com')?.url).toBe('https://creds.example.com/app')
      expect(byHost.get('future.example.com')!.lastVisitedAt).toBeLessThan(futureMs)
      expect(byHost.get('long-title.example.com')?.title).toBe(`${'a'.repeat(510)} `)
    }

    const ffPath = join(dir, 'places.sqlite')
    const ffDb = new SyncDatabase(ffPath)
    ffDb.exec(`
      CREATE TABLE moz_places (
        id INTEGER PRIMARY KEY,
        url LONGVARCHAR,
        title LONGVARCHAR,
        visit_count INTEGER,
        hidden INTEGER,
        last_visit_date INTEGER
      );
    `)
    ffDb
      .prepare('INSERT INTO moz_places VALUES (1, ?, ?, 7, 0, ?)')
      .run('https://linear.app/team', 'Linear', BigInt(visitMs) * 1000n)
    ffDb.close()
    const ffResult = readBrowserHistorySqlite(ffPath, 'firefox')
    expect(ffResult).toMatchObject({
      status: 'ok',
      entries: [
        { url: 'https://linear.app/team', title: 'Linear', visitCount: 7, lastVisitedAt: visitMs }
      ]
    })

    const safariPath = join(dir, 'History.db')
    const safariDb = new SyncDatabase(safariPath)
    safariDb.exec(`
      CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT NOT NULL, visit_count INTEGER NOT NULL);
      CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER NOT NULL, title TEXT, visit_time REAL NOT NULL);
    `)
    safariDb
      .prepare('INSERT INTO history_items (id, url, visit_count) VALUES (1, ?, 4)')
      .run('https://stripe.com/docs')
    safariDb
      .prepare('INSERT INTO history_visits (history_item, title, visit_time) VALUES (1, ?, ?)')
      .run('Stripe Docs', visitMs / 1000 - 978_307_200)
    safariDb.close()
    const safariResult = readBrowserHistorySqlite(safariPath, 'safari')
    expect(safariResult).toMatchObject({
      status: 'ok',
      entries: [
        {
          url: 'https://stripe.com/docs',
          title: 'Stripe Docs',
          visitCount: 4,
          lastVisitedAt: visitMs
        }
      ]
    })
  })

  it('reads past a committed rollback journal and refuses one that still needs a rollback', () => {
    const historyPath = join(makeTempDir(), 'History')
    const journalPath = `${historyPath}-journal`
    const db = new SyncDatabase(historyPath)
    // Chromium keeps its journal after each commit; SQLite then zeroes only the header.
    db.exec(`
      PRAGMA journal_mode = PERSIST;
      PRAGMA cache_size = 1;
      CREATE TABLE urls (
        id INTEGER PRIMARY KEY,
        url LONGVARCHAR,
        title LONGVARCHAR,
        visit_count INTEGER NOT NULL,
        hidden INTEGER NOT NULL,
        last_visit_time INTEGER NOT NULL
      );
    `)
    const visitMicros = (BigInt(Date.UTC(2026, 5, 1)) + 11_644_473_600_000n) * 1000n
    const insert = db.prepare(
      'INSERT INTO urls (url, title, visit_count, hidden, last_visit_time) VALUES (?, ?, ?, ?, ?)'
    )
    insert.run('https://example.com/', 'Example', 2, 0, visitMicros)
    expect(statSync(journalPath).size).toBeGreaterThan(0)
    expect(readBrowserHistorySqlite(historyPath, 'chromium')).toMatchObject({
      status: 'ok',
      entries: [{ url: 'https://example.com/', title: 'Example', visitCount: 2 }]
    })

    // A one-page cache spills the open transaction into the database file, so its journal is hot.
    db.exec('BEGIN')
    for (let i = 0; i < 200; i += 1) {
      insert.run(`https://example.com/${i}/${'x'.repeat(200)}`, 'Spill', 1, 0, visitMicros)
    }
    expect(readFileSync(journalPath).subarray(0, 8).toString('hex')).toBe('d9d505f920a163d7')
    expect(readBrowserHistorySqlite(historyPath, 'chromium')).toEqual({ status: 'locked' })
    db.exec('ROLLBACK')
    db.close()
  })
})
