import type SyncDatabase from '../../sqlite/sync-database'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from '../../browser/cookies/policy/cookie-import-exclusions'
import {
  normalizeCookiePartitionSite,
  readChromiumRowPartition,
  readSqliteFlag
} from '../../browser/cookies/sources/browser-cookie-source-partition'

// Chromium counts microseconds from 1601-01-01.
const CHROMIUM_EPOCH_OFFSET_US = 11_644_473_600_000_000n

function hostFilter(column: string): string {
  return `(${column} = ? OR ${column} = ? OR ${column} LIKE ? ESCAPE '\\')`
}

function hostParams(site: string): string[] {
  const escaped = site.replace(/[\\%_]/g, '\\$&')
  return [site, `.${site}`, `%.${escaped}`]
}

function parseBigIntField(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    return BigInt(value)
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value)
  }
  return null
}

function columnsOf(db: SyncDatabase, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .flatMap((column) =>
        column && typeof column === 'object' && 'name' in column && typeof column.name === 'string'
          ? [column.name]
          : []
      )
  )
}

function newestChromiumCookieAt(db: SyncDatabase, site: string, nowMs: number): number | null {
  const columns = columnsOf(db, 'cookies')
  const nowUs = (BigInt(nowMs) * 1000n + CHROMIUM_EPOCH_OFFSET_US).toString()
  const unexpired = columns.has('has_expires')
    ? '(has_expires = 0 OR expires_utc > CAST(? AS INTEGER))'
    : '(expires_utc = 0 OR expires_utc > CAST(? AS INTEGER))'
  // Replaced cookies can keep their original creation_utc while bumping last_update_utc.
  const freshUs = columns.has('last_update_utc')
    ? 'CASE WHEN COALESCE(last_update_utc, 0) > creation_utc THEN last_update_utc ELSE creation_utc END'
    : 'creation_utc'
  const extraColumns = ['name', 'top_frame_site_key', 'has_cross_site_ancestor', 'is_secure']
    .filter((col) => columns.has(col))
    .map((col) => `, ${col}`)
    .join('')
  // Why skip v20: app-bound rows can't be decrypted, so they'd import nothing (scan-source-rows.ts).
  const rows = db
    .prepare(
      `SELECT host_key, CAST((${freshUs}) AS TEXT) AS created${extraColumns} FROM cookies
       WHERE ${hostFilter('host_key')} AND ${unexpired}
       AND COALESCE(substr(encrypted_value, 1, 3), X'') != CAST('v20' AS BLOB)
       ORDER BY (${freshUs}) DESC`
    )
    .all(...hostParams(site), nowUs)
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      continue
    }
    const hostKey = 'host_key' in row && typeof row.host_key === 'string' ? row.host_key : ''
    const name = 'name' in row && typeof row.name === 'string' ? row.name : ''
    if (isGoogleSourceBoundCookie(name, hostKey) || isNonTransplantableCookieDomain(hostKey)) {
      continue
    }
    const partition = readChromiumRowPartition(row, columns)
    if (partition.status === 'unreadable') {
      continue
    }
    if (
      partition.status === 'partitioned' &&
      columns.has('is_secure') &&
      (!('is_secure' in row) || row.is_secure !== 1)
    ) {
      continue
    }
    const created = 'created' in row ? parseBigIntField(row.created) : null
    if (created !== null && created > CHROMIUM_EPOCH_OFFSET_US) {
      return Number((created - CHROMIUM_EPOCH_OFFSET_US) / 1000n)
    }
  }
  return null
}

// Mirrors firefox-origin-attributes.ts without pulling tldts into the lightweight worker bundle.
function readFirefoxDefaultPartitionKey(suffix: unknown): string | null {
  if (suffix === undefined || suffix === null || suffix === '') {
    return ''
  }
  if (typeof suffix !== 'string' || !suffix.startsWith('^')) {
    return null
  }
  let partitionKey = ''
  for (const [key, value] of new URLSearchParams(suffix.slice(1))) {
    if (key === 'partitionKey') {
      partitionKey = value
    } else if (value !== '' && value !== '0') {
      return null
    }
  }
  return partitionKey
}

function isImportableFirefoxPartition(
  partitionKey: string,
  hasPartitioned: boolean | null,
  isSecure: boolean
): boolean {
  if (hasPartitioned === null) {
    return false
  }
  if (!partitionKey) {
    return !hasPartitioned
  }
  if (!isSecure) {
    return false
  }
  const match = /^\(([^,()]+),([^,()]+)(?:,(\d+))?(,f)?\)$/.exec(partitionKey.replaceAll('+', ':'))
  if (!match || match[3] !== undefined) {
    return false
  }
  return normalizeCookiePartitionSite(`${match[1]}://${match[2]}/`) !== null
}

function newestFirefoxCookieAt(db: SyncDatabase, site: string, nowMs: number): number | null {
  const columns = columnsOf(db, 'moz_cookies')
  // Firefox 142 (schema 16) stores expiry in milliseconds; older schemas in seconds.
  const expiryMs =
    'CASE WHEN (SELECT user_version FROM pragma_user_version) >= 16 THEN expiry ELSE expiry * 1000 END'
  const extraColumns = ['name', 'originAttributes', 'isSecure', 'isPartitionedAttributeSet']
    .filter((col) => columns.has(col))
    .map((col) => `, ${col}`)
    .join('')
  // Replaced Firefox cookies keep creationTime and record the replacement in updateTime.
  const freshUs = columns.has('updateTime')
    ? 'CASE WHEN COALESCE(updateTime, 0) > creationTime THEN updateTime ELSE creationTime END'
    : 'creationTime'
  const rows = db
    .prepare(
      `SELECT host, CAST((${freshUs}) AS TEXT) AS created${extraColumns}
       FROM moz_cookies WHERE ${hostFilter('host')} AND ${expiryMs} > ?
       ORDER BY (${freshUs}) DESC`
    )
    .all(...hostParams(site), nowMs)
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      continue
    }
    const host = 'host' in row && typeof row.host === 'string' ? row.host : ''
    const name = 'name' in row && typeof row.name === 'string' ? row.name : ''
    if (isGoogleSourceBoundCookie(name, host) || isNonTransplantableCookieDomain(host)) {
      continue
    }
    const partitionKey = readFirefoxDefaultPartitionKey(
      'originAttributes' in row ? row.originAttributes : undefined
    )
    if (partitionKey === null) {
      continue
    }
    const hasPartitioned =
      'isPartitionedAttributeSet' in row ? readSqliteFlag(row.isPartitionedAttributeSet) : false
    const isSecure = 'isSecure' in row ? row.isSecure === 1 : false
    if (!isImportableFirefoxPartition(partitionKey, hasPartitioned, isSecure)) {
      continue
    }
    const created = 'created' in row ? parseBigIntField(row.created) : null
    if (created !== null && created > 0n) {
      return Number(created / 1000n)
    }
  }
  return null
}

/** When a source profile last wrote a cookie Orca could import for the site; null if it has none. */
export function newestImportableCookieAt(
  db: SyncDatabase,
  browserFamily: string,
  site: string,
  nowMs: number
): number | null {
  return browserFamily === 'firefox'
    ? newestFirefoxCookieAt(db, site, nowMs)
    : newestChromiumCookieAt(db, site, nowMs)
}
