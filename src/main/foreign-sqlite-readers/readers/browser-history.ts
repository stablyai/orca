import { statSync } from 'node:fs'
import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  MAX_BROWSER_HISTORY_ENTRIES,
  normalizeBrowserHistoryUrl
} from '#shared/workspace-session/workspace-session-browser-history'
import { isMacPrivacyDenial } from '../../browser/cookies/sources/browser-cookie-macos-privacy-denial'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  BrowserHistorySqliteFormat,
  BrowserHistorySqliteReadResult
} from '../browser-history-result'
import type { BrowserHistorySource } from '../browser-history-source'
import {
  createHistorySnapshot,
  isHistoryLockOrBusyError,
  readErrorCode
} from './browser-history-snapshot'
import { isRecord } from '#shared/validation/record'

// Chrome stores times as microseconds since 1601-01-01 UTC.
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000n
// Safari stores visit_time as seconds since 2001-01-01 UTC (Core Data / Cocoa epoch).
const SAFARI_EPOCH_OFFSET_SEC = 978_307_200
const MAX_IMPORTED_URL_CHARS = 2_048
const MAX_IMPORTED_TITLE_CHARS = 512

type RawHistoryRow = {
  url: unknown
  title: unknown
  visitCount: unknown
  lastVisitedAtMs: number
}

function parseMicrosecondBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return BigInt(value)
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return BigInt(Math.trunc(value))
  }
  return null
}

export function chromeTimeToEpochMs(chromeTime: unknown): number {
  const micros = parseMicrosecondBigInt(chromeTime)
  if (micros === null || micros <= 0n) {
    return 0
  }
  const ms = Number(micros / 1000n - CHROME_EPOCH_OFFSET_MS)
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

export function firefoxTimeToEpochMs(firefoxTime: unknown): number {
  const micros = parseMicrosecondBigInt(firefoxTime)
  if (micros === null || micros <= 0n) {
    return 0
  }
  const ms = Number(micros / 1000n)
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

export function safariTimeToEpochMs(safariSeconds: unknown): number {
  if (typeof safariSeconds !== 'number' || !Number.isFinite(safariSeconds) || safariSeconds <= 0) {
    return 0
  }
  return Math.floor((safariSeconds + SAFARI_EPOCH_OFFSET_SEC) * 1000)
}

function sanitizeImportableHistoryUrl(rawUrl: string): string | null {
  if (rawUrl.length === 0 || rawUrl.length > MAX_IMPORTED_URL_CHARS) {
    return null
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    // Strip embedded Basic-Auth credentials before writing to plaintext session history.
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
      return parsed.toString()
    }
    return rawUrl
  } catch {
    return null
  }
}

function normalizeImportedHistoryRows(rows: readonly RawHistoryRow[]): {
  entries: BrowserHistoryEntry[]
  skippedCount: number
  clamped: boolean
} {
  const seen = new Set<string>()
  const entries: BrowserHistoryEntry[] = []
  let skippedCount = 0
  let clamped = false
  const now = Date.now()

  for (const row of rows) {
    const sanitized = typeof row.url === 'string' ? sanitizeImportableHistoryUrl(row.url) : null
    if (!sanitized) {
      skippedCount += 1
      continue
    }
    if (!Number.isFinite(row.lastVisitedAtMs) || row.lastVisitedAtMs <= 0) {
      skippedCount += 1
      continue
    }
    const safeUrl = redactKagiSessionToken(sanitized)
    const normalizedUrl = normalizeBrowserHistoryUrl(safeUrl)
    if (!normalizedUrl || seen.has(normalizedUrl)) {
      continue
    }
    seen.add(normalizedUrl)
    const rawTitle =
      typeof row.title === 'string'
        ? sliceAtCodeUnitLimit(row.title.trim(), MAX_IMPORTED_TITLE_CHARS)
        : ''
    const safeMetadata = redactBrowserMetadata({ title: rawTitle })
    const rawCount =
      typeof row.visitCount === 'bigint'
        ? Number(row.visitCount)
        : typeof row.visitCount === 'number'
          ? row.visitCount
          : 1
    const visitCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(rawCount, 100_000) : 1
    // Clamp future timestamps so corrupt clocks cannot pin rows at the top forever.
    const lastVisitedAt = Math.min(row.lastVisitedAtMs, now)
    clamped ||= lastVisitedAt !== row.lastVisitedAtMs

    entries.push({
      url: safeUrl,
      normalizedUrl,
      // A preview must not keep a long SQLite string alive through a title slice.
      title:
        typeof row.title === 'string' && row.title.length > MAX_IMPORTED_TITLE_CHARS
          ? ownRetainedString(safeMetadata.title)
          : safeMetadata.title,
      lastVisitedAt,
      visitCount
    })
    if (entries.length >= MAX_BROWSER_HISTORY_ENTRIES) {
      break
    }
  }

  return { entries, skippedCount, clamped }
}

function queryHistoryRows(
  databasePath: string,
  format: BrowserHistorySqliteFormat
): RawHistoryRow[] {
  const limit = MAX_BROWSER_HISTORY_ENTRIES * 2
  const db = new SyncDatabase(databasePath, {
    foreignReadOnly: true,
    fileMustExist: true,
    timeout: 250
  })
  try {
    // A picked folder can contain arbitrary SQLite files. Never run a view as a history table.
    const tables =
      format === 'chromium'
        ? ['urls']
        : format === 'firefox'
          ? ['moz_places']
          : ['history_items', 'history_visits']
    const table = db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table' AND sql LIKE 'CREATE TABLE %'"
    )
    if (!tables.every((name) => table.get(name))) {
      throw new Error('Unsupported history schema')
    }
    if (format === 'chromium') {
      return db
        .prepare(
          `SELECT url, title, visit_count, CAST(last_visit_time AS TEXT) AS last_visit_time_text
           FROM urls
           WHERE hidden = 0 AND visit_count > 0 AND url != ''
           ORDER BY urls.last_visit_time DESC
           LIMIT ?`
        )
        .all(limit)
        .filter(isRecord)
        .map((row) => ({
          url: row.url,
          title: row.title,
          visitCount: row.visit_count,
          lastVisitedAtMs: chromeTimeToEpochMs(row.last_visit_time_text)
        }))
    }
    if (format === 'firefox') {
      return db
        .prepare(
          `SELECT url, title, visit_count, CAST(last_visit_date AS TEXT) AS last_visit_date_text
           FROM moz_places
           WHERE hidden = 0 AND visit_count > 0 AND last_visit_date IS NOT NULL
           ORDER BY moz_places.last_visit_date DESC
           LIMIT ?`
        )
        .all(limit)
        .filter(isRecord)
        .map((row) => ({
          url: row.url,
          title: row.title,
          visitCount: row.visit_count,
          lastVisitedAtMs: firefoxTimeToEpochMs(row.last_visit_date_text)
        }))
    }
    // Materialize the top N items first so the title lookup runs at most N times, not over all history.
    return db
      .prepare(
        `WITH top_items AS MATERIALIZED (
           SELECT hi.id AS id, hi.url AS url, hi.visit_count AS visit_count, MAX(v.visit_time) AS last_visit_time
           FROM history_items hi
           JOIN history_visits v ON v.history_item = hi.id
           WHERE hi.url IS NOT NULL AND hi.url != ''
           GROUP BY hi.id
           ORDER BY last_visit_time DESC
           LIMIT ?
         )
         SELECT
           t.url AS url,
           t.visit_count AS visit_count,
           t.last_visit_time AS last_visit_time,
           (
             SELECT hv.title FROM history_visits hv
             WHERE hv.history_item = t.id AND hv.title IS NOT NULL AND hv.title != ''
             ORDER BY hv.visit_time DESC
             LIMIT 1
           ) AS title
         FROM top_items t
         ORDER BY t.last_visit_time DESC`
      )
      .all(limit)
      .filter(isRecord)
      .map((row) => ({
        url: row.url,
        title: row.title,
        visitCount: row.visit_count,
        lastVisitedAtMs: safariTimeToEpochMs(row.last_visit_time)
      }))
  } finally {
    db.close()
  }
}

/** Run only in the foreign SQLite worker: browser History DBs can be tens of megabytes with WALs. */
export function readBrowserHistorySqlite(
  dbPath: string,
  format: BrowserHistorySqliteFormat,
  fileIdentity?: BrowserHistorySource
): BrowserHistorySqliteReadResult & { clamped?: boolean } {
  try {
    if (!statSync(dbPath).isFile()) {
      return { status: 'error' }
    }
  } catch (err) {
    const code = readErrorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'missing' }
    }
    if (isMacPrivacyDenial(err)) {
      return { status: 'permission-denied' }
    }
    return { status: 'error' }
  }

  let snapshot: { databasePath: string; cleanup: () => void } | null = null
  try {
    snapshot = createHistorySnapshot(dbPath, fileIdentity)
    const rows = normalizeImportedHistoryRows(queryHistoryRows(snapshot.databasePath, format))
    return { status: 'ok', ...rows }
  } catch (err) {
    if (isMacPrivacyDenial(err)) {
      return { status: 'permission-denied' }
    }
    if (isHistoryLockOrBusyError(err)) {
      return { status: 'locked' }
    }
    return { status: 'error' }
  } finally {
    try {
      snapshot?.cleanup()
    } catch {
      /* best-effort snapshot cleanup */
    }
  }
}
