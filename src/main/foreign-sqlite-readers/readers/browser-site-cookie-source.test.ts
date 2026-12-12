import { describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { newestImportableCookieAt } from './browser-site-cookie-source'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const CHROMIUM_EPOCH_OFFSET_US = 11_644_473_600_000_000n
const chromiumTime = (ms: number): string =>
  (BigInt(ms) * 1000n + CHROMIUM_EPOCH_OFFSET_US).toString()

function chromiumDb(
  rows: [host: string, name: string, createdMs: number, expiresMs: number, enc: string | null][]
) {
  const db = new SyncDatabase(':memory:')
  db.exec(`CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, encrypted_value BLOB,
    expires_utc INTEGER, has_expires INTEGER)`)
  const insert = db.prepare(
    'INSERT INTO cookies VALUES (CAST(? AS INTEGER), ?, ?, ?, CAST(? AS INTEGER), 1)'
  )
  for (const [host, name, created, expires, enc] of rows) {
    insert.run(
      chromiumTime(created),
      host,
      name,
      enc === null ? null : Buffer.from(enc),
      chromiumTime(expires)
    )
  }
  return db
}

describe('newestImportableCookieAt', () => {
  it('reads Chromium creation times for the site and its subdomains, skipping what import cannot use', () => {
    const db = chromiumDb([
      ['github.com', '_gh_sess', NOW - 5 * HOUR, NOW + HOUR, 'v10xx'],
      ['.gist.github.com', 'logged_in', NOW - 3 * HOUR, NOW + HOUR, null],
      // App-bound rows never decrypt, and expired rows never import.
      ['.github.com', 'v20_sess', NOW - HOUR, NOW + HOUR, 'v20xx'],
      ['github.com', 'old_sess', NOW - 2 * HOUR, NOW - HOUR, 'v10xx'],
      // Device-bound Google cookies never import; ordinary Google session cookies do.
      ['.google.com', 'SID', NOW - 4 * HOUR, NOW + HOUR, 'v10xx'],
      ['.google.com', 'SIDCC', NOW - HOUR, NOW + HOUR, 'v10xx'],
      // A look-alike host is another site; LIKE wildcards stay literal.
      ['notgithub.com', 's', NOW, NOW + HOUR, 'v10xx'],
      ['sub.aXb.example', 's', NOW, NOW + HOUR, 'v10xx']
    ])
    expect(newestImportableCookieAt(db, 'chrome', 'github.com', NOW)).toBe(NOW - 3 * HOUR)
    expect(newestImportableCookieAt(db, 'chrome', 'google.com', NOW)).toBe(NOW - 4 * HOUR)
    expect(newestImportableCookieAt(db, 'chrome', 'a_b.example', NOW)).toBeNull()
    expect(newestImportableCookieAt(db, 'chrome', 'gitlab.com', NOW)).toBeNull()
  })

  it('uses Chromium last_update_utc and skips unreadable schema-22 partitioned rows', () => {
    const db = new SyncDatabase(':memory:')
    db.exec(`CREATE TABLE cookies (creation_utc INTEGER, last_update_utc INTEGER, host_key TEXT,
      name TEXT, encrypted_value BLOB, expires_utc INTEGER, has_expires INTEGER,
      top_frame_site_key TEXT NOT NULL DEFAULT '')`)
    const insert = db.prepare(
      'INSERT INTO cookies VALUES (CAST(? AS INTEGER), CAST(? AS INTEGER), ?, ?, ?, CAST(? AS INTEGER), 1, ?)'
    )
    // Schema-22 row with top_frame_site_key but no has_cross_site_ancestor column is unreadable.
    insert.run(
      chromiumTime(NOW - HOUR),
      chromiumTime(NOW - HOUR),
      'github.com',
      'part',
      Buffer.from('v10xx'),
      chromiumTime(NOW + HOUR),
      'https://example.com'
    )
    // Unpartitioned cookie updated after creation uses last_update_utc.
    insert.run(
      chromiumTime(NOW - 5 * HOUR),
      chromiumTime(NOW - 2 * HOUR),
      'github.com',
      'sess',
      Buffer.from('v10xx'),
      chromiumTime(NOW + HOUR),
      ''
    )
    expect(newestImportableCookieAt(db, 'chrome', 'github.com', NOW)).toBe(NOW - 2 * HOUR)
  })

  it('reads Firefox default-context and supported partitioned rows in both expiry units', () => {
    for (const [schema, expiryScale] of [
      [16, 1],
      [15, 1 / 1000]
    ] as const) {
      const db = new SyncDatabase(':memory:')
      db.exec(`CREATE TABLE moz_cookies (host TEXT, name TEXT, expiry INTEGER, creationTime INTEGER,
        isSecure INTEGER NOT NULL DEFAULT 1, isPartitionedAttributeSet INTEGER NOT NULL DEFAULT 0,
        originAttributes TEXT NOT NULL DEFAULT ''); PRAGMA user_version = ${schema}`)
      const insert = db.prepare('INSERT INTO moz_cookies VALUES (?, ?, ?, ?, ?, ?, ?)')
      const expiry = Math.round((NOW + HOUR) * expiryScale)
      insert.run('.figma.com', 'sess', expiry, (NOW - 2 * HOUR) * 1000, 1, 0, '')
      // Supported default-context partition (TCP/CHIPS) counts when secure.
      insert.run(
        '.figma.com',
        'chips',
        expiry,
        (NOW - HOUR) * 1000,
        1,
        1,
        '^partitionKey=%28https%2Cexample.com%29'
      )
      // Container cookies stay out of imports.
      insert.run('.figma.com', 'container', expiry, NOW * 1000, 1, 0, '^userContextId=2')
      insert.run(
        '.figma.com',
        'expired',
        Math.round((NOW - HOUR) * expiryScale),
        NOW * 1000,
        1,
        0,
        ''
      )
      // Device-bound Google cookies never import in Firefox either.
      insert.run('.google.com', 'SID', expiry, (NOW - 3 * HOUR) * 1000, 1, 0, '')
      insert.run('.google.com', 'SIDCC', expiry, NOW * 1000, 1, 0, '')
      expect(newestImportableCookieAt(db, 'firefox', 'figma.com', NOW)).toBe(NOW - HOUR)
      expect(newestImportableCookieAt(db, 'firefox', 'google.com', NOW)).toBe(NOW - 3 * HOUR)
    }
  })
})
