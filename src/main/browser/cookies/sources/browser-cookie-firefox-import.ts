import { DatabaseSync } from 'node:sqlite'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { readFirefoxRowPartition } from './browser-cookie-source-partition'
import { importValidatedCookies } from '../imports/import-validated-cookies'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import { databaseSameSite, deriveUrl, type ValidatedCookie } from './browser-cookie-validation'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import { diag } from '../browser-cookie-import-diagnostics'
import { isMacPrivacyDenial } from './browser-cookie-macos-privacy-denial'

type FirefoxRow = Record<string, unknown> & {
  name: string
  value: string
  host: string
  path: string
  expiry: number
  isSecure: number
  isHttpOnly: number
  sameSite: number
  isPartitionedAttributeSet?: number
}

export async function importCookiesFromFirefox(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions
): Promise<BrowserCookieImportResult> {
  diag(`importCookiesFromFirefox: partition="${targetPartition}"`)

  const tmpDir = mkdtempSync(join(tmpdir(), 'orca-cookie-import-'))
  const tmpCookiesPath = join(tmpDir, 'cookies.sqlite')

  try {
    copyFileSync(browser.cookiesPath, tmpCookiesPath)
    for (const suffix of ['-wal', '-shm'] as const) {
      const sidecar = browser.cookiesPath + suffix
      if (existsSync(sidecar)) {
        try {
          copyFileSync(sidecar, tmpCookiesPath + suffix)
        } catch {
          /* Sidecars may disappear while Firefox updates its database. */
        }
      }
    }
  } catch (err) {
    // A lock outlasting the retries only orphans the temp dir.
    await removeTree(tmpDir).catch(() => {})
    const code = isMacPrivacyDenial(err) ? 'macFullDiskAccess' : 'databaseCopyFailed'
    return browserCookieImportFailure(code, { browser: 'Firefox' })
  }

  try {
    let firefoxColumns: Set<string>
    let rows: FirefoxRow[]
    try {
      const db = new DatabaseSync(tmpCookiesPath, { readOnly: true })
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
        // Why: Firefox 142 (cookie schema 16) began storing expiry in milliseconds; ESR 140 still writes seconds.
        const expirySeconds =
          'CASE WHEN (SELECT user_version FROM pragma_user_version) >= 16 THEN expiry / 1000.0 ELSE expiry END'
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly the FirefoxRow columns; null name/host/value are guarded below.
        rows = db
          .prepare(
            `SELECT name, value, host, path, ${expirySeconds} AS expiry, isSecure, isHttpOnly, sameSite${partitionColumn} FROM moz_cookies`
          )
          .all() as FirefoxRow[]
      } finally {
        db.close()
      }
    } finally {
      // Windows cannot delete the copied snapshot while SQLite, or an AV scan, still holds it.
      await removeTree(tmpDir).catch(() => {})
    }

    diag(`  Firefox source has ${rows.length} cookies`)
    if (rows.length === 0) {
      return browserCookieImportFailure('noCookies', { browser: 'Firefox' })
    }

    const now = Math.floor(Date.now() / 1000)
    const validated: ValidatedCookie[] = []
    for (const row of rows) {
      if (!row.name || !row.host) {
        continue
      }
      if (row.expiry > 0 && row.expiry < now) {
        continue
      }

      const domain = row.host
      const secure = row.isSecure === 1
      const url = deriveUrl(domain, secure)
      if (!url) {
        continue
      }

      validated.push({
        url,
        name: row.name,
        value: row.value ?? '',
        domain,
        path: row.path || '/',
        secure,
        httpOnly: row.isHttpOnly === 1,
        sameSite: databaseSameSite(row.sameSite),
        expirationDate: row.expiry > 0 ? row.expiry : undefined,
        partition: readFirefoxRowPartition(row, firefoxColumns)
      })
    }

    if (validated.length === 0) {
      return browserCookieImportFailure('noValidCookies', { browser: 'Firefox' })
    }

    return await importValidatedCookies(
      validated,
      rows.length,
      cookieImportTarget(targetPartition),
      options
    )
  } catch (err) {
    diag(`  Firefox import failed: ${String(err)}`)
    return browserCookieImportFailure('importFailedTryClosing', { browser: 'Firefox' })
  }
}
