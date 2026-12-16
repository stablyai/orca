import SyncDatabase from '../../../sqlite/sync-database'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BigIntStats } from 'node:fs'
import { copyFile, mkdtemp, stat } from 'node:fs/promises'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { readSqliteFlag } from './browser-cookie-source-partition'
import {
  readFirefoxOriginAttributes,
  readFirefoxOriginSuffix,
  readFirefoxPartition,
  type FirefoxCookieContext
} from './firefox-origin-attributes'
import { readFirefoxSessionCookies } from './firefox-session-cookies'
import { importValidatedCookies } from '../imports/import-validated-cookies'
import { cookieImportSiteFilter } from '../policy/cookie-import-site-filter'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import { databaseSameSite, deriveUrl, type ValidatedCookie } from './browser-cookie-validation'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import { diag } from '../browser-cookie-import-diagnostics'
import { isMacPrivacyDenial } from './browser-cookie-macos-privacy-denial'
import { errnoCode } from './firefox-profiles-ini'

type FirefoxRow = Record<string, unknown> & {
  name: string | null
  value: string | null
  host: string
  path: string
  expiry: number
  isSecure: number
  isHttpOnly: number
  sameSite: number
  originAttributes?: unknown
  isPartitionedAttributeSet?: number
}

type FirefoxCookie = {
  name: string
  value: string
  host: string
  path: string
  // Seconds; 0 marks a session cookie.
  expiry: number
  sessionExpiry: number
  secure: boolean
  httpOnly: boolean
  sameSite: number
  context: FirefoxCookieContext
  hasPartitionedAttribute: boolean | null
}

// Firefox 142+ counts expiry in milliseconds; seconds stay below 1e11 until the year 5138.
function firefoxExpirySeconds(expiry: number): number {
  return expiry > 1e11 ? expiry / 1000 : expiry
}

async function sidecarState(path: string): Promise<BigIntStats | null> {
  try {
    return await stat(path, { bigint: true })
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') {
      return null
    }
    throw err
  }
}

function unchanged(before: BigIntStats | null, after: BigIntStats | null): boolean {
  return before === null || after === null
    ? before === after
    : before.dev === after.dev &&
        before.ino === after.ino &&
        before.size === after.size &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs
}

export async function importCookiesFromFirefox(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions
): Promise<BrowserCookieImportResult> {
  diag(`importCookiesFromFirefox: partition="${targetPartition}"`)

  const tmpDir = await mkdtemp(join(tmpdir(), 'orca-cookie-import-'))
  const tmpCookiesPath = join(tmpDir, 'cookies.sqlite')

  const wal = `${browser.cookiesPath}-wal`
  const journal = `${browser.cookiesPath}-journal`
  let copiedDatabase = false
  try {
    const databaseBefore = await stat(browser.cookiesPath, { bigint: true })
    // A rollback journal can cover uncommitted pages even while the database metadata is stable.
    if (await sidecarState(journal)) {
      throw new Error('Firefox cookie database has a rollback journal')
    }
    const walBefore = await sidecarState(wal)
    await copyFile(browser.cookiesPath, tmpCookiesPath)
    copiedDatabase = true
    // SQLite rebuilds SHM. A checkpoint or WAL reset during either copy invalidates the pair.
    if (walBefore) {
      await copyFile(wal, `${tmpCookiesPath}-wal`)
    }
    if (
      (await sidecarState(journal)) ||
      !unchanged(walBefore, await sidecarState(wal)) ||
      !unchanged(databaseBefore, await stat(browser.cookiesPath, { bigint: true })) ||
      (await stat(tmpCookiesPath, { bigint: true })).size !== databaseBefore.size ||
      (walBefore && (await stat(`${tmpCookiesPath}-wal`, { bigint: true })).size !== walBefore.size)
    ) {
      throw new Error('Firefox cookie database changed during copy')
    }
  } catch (err) {
    // A lock outlasting the retries only orphans the temp dir.
    await removeTree(tmpDir).catch(() => {})
    const errCode = errnoCode(err)
    const code = isMacPrivacyDenial(err)
      ? 'macFullDiskAccess'
      : !copiedDatabase && (errCode === 'ENOENT' || errCode === 'ENOTDIR')
        ? 'databaseNotFound'
        : 'databaseCopyFailed'
    return browserCookieImportFailure(code, { browser: 'Firefox' })
  }

  try {
    let firefoxColumns: Set<string>
    let rows: FirefoxRow[]
    try {
      const db = new SyncDatabase(tmpCookiesPath, {
        foreignReadOnly: true,
        timeout: 250
      })
      try {
        // Older Firefox schemas lack the server-declared partition column.
        firefoxColumns = new Set(
          (db.prepare('PRAGMA table_info(moz_cookies)').all() as { name: string }[]).map(
            (column) => column.name
          )
        )
        const partitionColumn = firefoxColumns.has('isPartitionedAttributeSet')
          ? ', isPartitionedAttributeSet'
          : ''
        const originColumn = firefoxColumns.has('originAttributes') ? ', originAttributes' : ''
        // Why: Firefox 142 (cookie schema 16) began storing expiry in milliseconds; ESR 140 still writes seconds.
        const expirySeconds =
          'CASE WHEN (SELECT user_version FROM pragma_user_version) >= 16 THEN expiry / 1000.0 ELSE expiry END'
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly the FirefoxRow columns; null name/value default to empty and null host is skipped below.
        rows = db
          .prepare(
            `SELECT name, value, host, path, ${expirySeconds} AS expiry, isSecure, isHttpOnly, sameSite${partitionColumn}${originColumn} FROM moz_cookies`
          )
          .all() as FirefoxRow[]
      } finally {
        db.close()
      }
    } finally {
      // Windows cannot delete the copied snapshot while SQLite, or an AV scan, still holds it.
      await removeTree(tmpDir).catch(() => {})
    }

    const hasPartitionColumn = firefoxColumns.has('isPartitionedAttributeSet')
    const sessionStore = await readFirefoxSessionCookies(dirname(browser.cookiesPath))
    if (sessionStore.error !== undefined) {
      return browserCookieImportFailure('readFailed', { browser: 'Firefox' })
    }
    const sessionCookies = sessionStore.cookies
    // Session-store rows go first so a cookies.sqlite row for the same slot wins.
    const sourceCookies: FirefoxCookie[] = [
      ...sessionCookies.map((cookie) => {
        const context = readFirefoxOriginAttributes(cookie.originAttributes)
        return {
          name: cookie.name,
          value: cookie.value,
          host: cookie.host,
          path: cookie.path,
          // Imported as a session cookie, but an elapsed session deadline still drops it.
          sessionExpiry: firefoxExpirySeconds(cookie.expiry ?? 0),
          expiry: 0,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          sameSite: cookie.sameSite,
          context,
          // Without a partition key Firefox stores and sends the cookie unpartitioned (CHIPS off).
          hasPartitionedAttribute:
            cookie.isPartitioned && context.kind === 'default' && context.partitionKey !== ''
        }
      }),
      ...rows.map((row) => ({
        name: row.name ?? '',
        value: row.value ?? '',
        host: row.host,
        path: row.path,
        sessionExpiry: 0,
        expiry: row.expiry,
        secure: row.isSecure === 1,
        httpOnly: row.isHttpOnly === 1,
        sameSite: row.sameSite,
        context: readFirefoxOriginSuffix(row.originAttributes),
        hasPartitionedAttribute: hasPartitionColumn
          ? readSqliteFlag(row.isPartitionedAttributeSet)
          : false
      }))
    ]

    if (sourceCookies.length === 0) {
      return browserCookieImportFailure('noCookies', { browser: 'Firefox' })
    }

    // Other sites' rows, valid or not, are neither imported nor counted as skipped.
    const inSites = cookieImportSiteFilter(options.sites)
    const scopedCookies = inSites
      ? sourceCookies.filter((cookie) => typeof cookie.host === 'string' && inSites(cookie.host))
      : sourceCookies
    if (options.sites && scopedCookies.length === 0) {
      return browserCookieImportFailure('noCookiesForSites', { sites: options.sites.join(', ') })
    }
    const now = Math.floor(Date.now() / 1000)
    const validated: ValidatedCookie[] = []
    let isolatedSkipped = 0
    let unstorablePartitionSkipped = 0
    for (const cookie of scopedCookies) {
      if (!cookie.host) {
        continue
      }
      const deadline = cookie.expiry || cookie.sessionExpiry
      if (deadline > 0 && deadline < now) {
        continue
      }
      // Container and private-context copies would overwrite the user's own login at the same slot.
      if (cookie.context.kind === 'isolated') {
        isolatedSkipped += 1
        continue
      }

      const domain = cookie.host
      const url = deriveUrl(domain, cookie.secure)
      if (!url) {
        continue
      }

      let partition = readFirefoxPartition(
        cookie.context.partitionKey,
        domain,
        cookie.hasPartitionedAttribute
      )
      // Chromium has no partition for non-web schemes and refuses a partitioned cookie without Secure.
      if (!partition || (partition.status === 'partitioned' && !cookie.secure)) {
        unstorablePartitionSkipped += 1
        partition = {
          status: 'unreadable',
          reason: 'Firefox partition cannot be stored in Chromium'
        }
      }
      const sameSite = databaseSameSite(cookie.sameSite)
      validated.push({
        url,
        name: cookie.name,
        value: cookie.value,
        domain,
        path: cookie.path || '/',
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        // Firefox sends unset-SameSite cookies in frames; Chromium's Lax default would strand a partitioned copy.
        sameSite:
          partition.status === 'partitioned' && sameSite === 'unspecified'
            ? 'no_restriction'
            : sameSite,
        expirationDate: cookie.expiry > 0 ? cookie.expiry : undefined,
        partition
      })
    }
    diag(
      `  Firefox source has ${rows.length} stored and ${sessionCookies.length} session cookies, ${isolatedSkipped} container or private-context and ${unstorablePartitionSkipped} unstorable partitioned skipped`
    )
    if (validated.length === 0) {
      return browserCookieImportFailure('noValidCookies', { browser: 'Firefox' })
    }

    return await importValidatedCookies(
      validated,
      scopedCookies.length,
      cookieImportTarget(targetPartition),
      options
    )
  } catch (err) {
    diag(`  Firefox import failed: ${String(err)}`)
    return browserCookieImportFailure('importFailedTryClosing', { browser: 'Firefox' })
  }
}
