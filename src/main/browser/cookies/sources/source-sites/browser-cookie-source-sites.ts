import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieSourceSite,
  BrowserCookieSourceSitesResult
} from '#shared/browser/cookies/browser-cookie-source-sites'
import { cookieImportSite } from '#shared/browser/cookies/cookie-import-sites'
import { createChromiumCookieSnapshot } from '../../chromium/chromium-cookie-snapshot'
import { chromiumTimestampToUnix } from '../chromium-cookie-time'
import { decodeSafariBinaryCookies } from '../browser-cookie-safari-parser'
import { readFirefoxOriginAttributes, readFirefoxOriginSuffix } from '../firefox-origin-attributes'
import { readFirefoxSessionCookies } from '../firefox-session-cookies'
import { resolveCookieImportBrowser } from '../resolve-cookie-import-browser'
import { isMacPrivacyDenial } from '../browser-cookie-macos-privacy-denial'
import type { CookieSiteSource } from './browser-cookie-source-sites-protocol'

type SourceHost = { host: string; expiresAt: number }

function countSites(hosts: Iterable<SourceHost>): Map<string, number> {
  const now = Date.now() / 1_000
  const counts = new Map<string, number>()
  const siteByHost = new Map<string, string | null>()
  for (const { host, expiresAt } of hosts) {
    if (expiresAt > 0 && expiresAt <= now) {
      continue
    }
    let site = siteByHost.get(host)
    if (site === undefined) {
      site = cookieImportSite(host)
      siteByHost.set(host, site)
    }
    if (site) {
      counts.set(site, (counts.get(site) ?? 0) + 1)
    }
  }
  return counts
}

function rankSites(counts: Map<string, number>): BrowserCookieSourceSite[] {
  return [...counts]
    .map(([site, cookies]) => ({ site, cookies }))
    .sort((a, b) => b.cookies - a.cookies || a.site.localeCompare(b.site))
}

function firefoxExpirySeconds(expiry: number): number {
  return expiry > 1e11 ? expiry / 1000 : expiry
}

class SnapshotCopyError extends Error {
  constructor(cause: unknown) {
    super('snapshot-copy-failed', { cause })
  }
}

function createSnapshot(sourcePath: string, fileName: string) {
  try {
    return createChromiumCookieSnapshot(sourcePath, { fileName })
  } catch (error) {
    throw new SnapshotCopyError(error)
  }
}

function cleanupSnapshot(snapshot: ReturnType<typeof createChromiumCookieSnapshot>): void {
  try {
    snapshot.cleanup()
  } catch {
    /* best-effort on Windows AV locks */
  }
}

function hasDatabaseSync(value: unknown): value is { DatabaseSync: typeof DatabaseSync } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'DatabaseSync' in value &&
    typeof value.DatabaseSync === 'function'
  )
}

function openReadOnlySqlite(databasePath: string): DatabaseSync {
  const sqlite: unknown =
    typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
  if (!hasDatabaseSync(sqlite)) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  return new sqlite.DatabaseSync(databasePath, { readOnly: true, readBigInts: true })
}

// The review needs only an aggregate for the selected installed profile. Never read login fields or unlock a keychain here.
export function countProfilePasswords(directory: string): number | undefined {
  let total: number | undefined
  try {
    for (const name of ['Login Data', 'Login Data For Account']) {
      const path = join(directory, name)
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
        continue
      }
      const db = openReadOnlySqlite(path)
      try {
        const columns = new Set(
          db
            .prepare('PRAGMA table_info(logins)')
            .all()
            .flatMap((column) => (typeof column.name === 'string' ? [column.name] : []))
        )
        // Match readLoginRows: only origin_url, username_value, and password_value are required.
        if (
          !columns.has('origin_url') ||
          !columns.has('username_value') ||
          !columns.has('password_value')
        ) {
          return undefined
        }
        const filters = [
          ...(columns.has('blacklisted_by_user') ? ['blacklisted_by_user = 0'] : []),
          ...(columns.has('scheme') ? ['scheme = 0'] : []),
          "typeof(origin_url) = 'text'",
          "typeof(password_value) = 'blob'",
          'length(password_value) > 0'
        ].join(' AND ')
        const row = db.prepare(`SELECT count(*) AS total FROM logins WHERE ${filters}`).get()
        if (row === undefined) {
          return undefined
        }
        total = (total ?? 0) + Number(row.total)
      } finally {
        db.close()
      }
    }
    return total
  } catch {
    return undefined
  }
}

function readChromiumHosts(sourcePath: string): SourceHost[] {
  // Host and expiry columns are plain text, so listing never needs the source's keychain key.
  const snapshot = createSnapshot(sourcePath, 'Cookies')
  try {
    const db = openReadOnlySqlite(snapshot.databasePath)
    try {
      const hosts: SourceHost[] = []
      for (const row of db
        .prepare('SELECT host_key AS host, expires_utc AS expires FROM cookies')
        .all()) {
        if (typeof row.host === 'string') {
          const expires = row.expires
          hosts.push({
            host: row.host,
            expiresAt: chromiumTimestampToUnix(
              typeof expires === 'bigint' || typeof expires === 'number' ? expires : 0
            )
          })
        }
      }
      return hosts
    } finally {
      db.close()
    }
  } finally {
    cleanupSnapshot(snapshot)
  }
}

async function readFirefoxHosts(sourcePath: string): Promise<SourceHost[]> {
  const hosts: SourceHost[] = []
  const snapshot = createSnapshot(sourcePath, 'cookies.sqlite')
  try {
    const db = openReadOnlySqlite(snapshot.databasePath)
    try {
      const columns = new Set(
        db
          .prepare('PRAGMA table_info(moz_cookies)')
          .all()
          .flatMap((c) => (typeof c.name === 'string' ? [c.name] : []))
      )
      const originColumn = columns.has('originAttributes') ? ', originAttributes' : ''
      const sql = `SELECT host, CASE WHEN (SELECT user_version FROM pragma_user_version) >= 16
        THEN expiry / 1000.0 ELSE expiry END AS expires${originColumn} FROM moz_cookies`
      for (const row of db.prepare(sql).all()) {
        if (
          typeof row.host !== 'string' ||
          readFirefoxOriginSuffix(row.originAttributes).kind === 'isolated'
        ) {
          continue
        }
        hosts.push({ host: row.host, expiresAt: Number(row.expires) || 0 })
      }
    } finally {
      db.close()
    }
  } finally {
    cleanupSnapshot(snapshot)
  }
  const sessionStore = await readFirefoxSessionCookies(dirname(sourcePath))
  if (sessionStore.error) {
    throw new Error(sessionStore.error)
  }
  for (const cookie of sessionStore.cookies) {
    if (readFirefoxOriginAttributes(cookie.originAttributes).kind === 'isolated') {
      continue
    }
    hosts.push({ host: cookie.host, expiresAt: firefoxExpirySeconds(cookie.expiry ?? 0) })
  }
  return hosts
}

async function sourceHosts(browser: CookieSiteSource): Promise<SourceHost[]> {
  if (browser.family === 'firefox') {
    return readFirefoxHosts(browser.cookiesPath)
  }
  if (browser.family === 'safari') {
    return decodeSafariBinaryCookies(readFileSync(browser.cookiesPath)).map((cookie) => ({
      host: cookie.domain,
      expiresAt: cookie.expirationDate ?? 0
    }))
  }
  return readChromiumHosts(browser.cookiesPath)
}

export async function countCookieImportSourceSites(source: CookieSiteSource): Promise<number> {
  return countSites(await sourceHosts(source)).size
}

/** Sites with unexpired cookies in a source profile, most cookies first. Returns no cookie values. */
export async function listCookieImportSourceSites(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<BrowserCookieSourceSitesResult> {
  const browser = await resolveCookieImportBrowser(request)
  if ('reason' in browser) {
    return browser
  }
  if (!existsSync(browser.cookiesPath)) {
    return browserCookieImportFailure('databaseNotFound', { browser: browser.label })
  }
  try {
    return { ok: true, sites: rankSites(countSites(await sourceHosts(browser))) }
  } catch (error) {
    const isCopyError = error instanceof SnapshotCopyError
    const underlying = isCopyError ? error.cause : error
    if (isMacPrivacyDenial(underlying)) {
      return browser.family === 'safari'
        ? browserCookieImportFailure('safariFullDiskAccess')
        : browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
    }
    if (isCopyError) {
      return browserCookieImportFailure('databaseCopyFailed', { browser: browser.label })
    }
    return browserCookieImportFailure('readFailed', { browser: browser.label })
  }
}
