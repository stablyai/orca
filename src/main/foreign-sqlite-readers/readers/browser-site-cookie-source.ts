import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, relative } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import type { SiteCookieSource } from '../browser-site-cookie-source-result'
import {
  CHROMIUM_BROWSERS,
  type DetectedBrowser
} from '../../browser/cookies/sources/browser-cookie-source-profiles'
import {
  detectFirefox,
  detectInstalledBrowserByFamily,
  selectBrowserProfile
} from '../../browser/cookies/sources/browser-cookie-detection'
import { firefoxInstallLocations } from '../../browser/cookies/sources/firefox-profiles-ini'
import { createHistorySnapshot } from './browser-history-snapshot'
import { newestImportableCookieAt } from './browser-site-cookie-query'

export { newestImportableCookieAt }

type ProfileReadResult = { ok: true; newest: number | null } | { ok: false }

function readProfile(
  cookiesPath: string,
  browserFamily: string,
  site: string,
  nowMs: number
): ProfileReadResult {
  let snapshot: { databasePath: string; cleanup: () => void } | null = null
  try {
    // A copy, because the browser may hold its database locked while it runs.
    snapshot = createHistorySnapshot(cookiesPath)
    const db = new SyncDatabase(snapshot.databasePath, {
      foreignReadOnly: true,
      fileMustExist: true,
      timeout: 250
    })
    try {
      return { ok: true, newest: newestImportableCookieAt(db, browserFamily, site, nowMs) }
    } finally {
      db.close()
    }
  } catch {
    return { ok: false }
  } finally {
    try {
      snapshot?.cleanup()
    } catch {
      /* best-effort snapshot cleanup */
    }
  }
}

// Real paths, so a symlink inside Firefox's folder can't lead somewhere else.
function realPathOrNull(path: string | undefined): string | null {
  try {
    return path === undefined ? null : realpathSync(path)
  } catch {
    return null
  }
}

function isPathUnderFirefoxRoot(path: string | undefined): boolean {
  const resolved = realPathOrNull(path)
  return (
    resolved !== null &&
    firefoxInstallLocations().some(({ iniDir }) => {
      const root = realPathOrNull(iniDir)
      const rel = root === null ? '' : relative(root, resolved)
      return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    })
  )
}

/** Firefox profiles or symlinked DBs outside Firefox's folder could raise an OS access prompt. */
function isUnderBrowserRoot(browser: DetectedBrowser, directory: string): boolean {
  if (browser.family !== 'firefox') {
    return true
  }
  return isPathUnderFirefoxRoot(browser.profileFolders?.get(directory))
}

function isFirefoxDatabaseUnderRoot(cookiesPath: string): boolean {
  if (!isPathUnderFirefoxRoot(cookiesPath)) {
    return false
  }
  for (const suffix of ['-wal', '-shm', '-journal'] as const) {
    const sidecar = cookiesPath + suffix
    if (existsSync(sidecar) && !isPathUnderFirefoxRoot(sidecar)) {
      return false
    }
  }
  return true
}

async function detectSourceBrowsers(): Promise<DetectedBrowser[]> {
  // Why no Safari: reading its container can raise a macOS privacy prompt, never acceptable unasked.
  const found = await Promise.all([
    ...CHROMIUM_BROWSERS.map((browser) =>
      detectInstalledBrowserByFamily(browser.family).catch(() => null)
    ),
    detectFirefox().catch(() => null)
  ])
  return found.filter((browser): browser is DetectedBrowser => browser !== null)
}

/** The profile on this computer that most recently wrote importable cookies for the site. */
export async function readBrowserSiteCookieSource(
  site: string,
  nowMs: number
): Promise<SiteCookieSource | null> {
  let best: SiteCookieSource | null = null
  let profilesAttempted = 0
  let profilesRead = 0
  for (const browser of await detectSourceBrowsers()) {
    const directories = (
      browser.profiles.length
        ? browser.profiles.map((profile) => profile.directory)
        : [browser.selectedProfile]
    ).filter((directory) => isUnderBrowserRoot(browser, directory))
    for (const directory of directories) {
      const selected = await selectBrowserProfile(browser, directory).catch(() => null)
      if (!selected) {
        continue
      }
      if (browser.family === 'firefox' && !isFirefoxDatabaseUnderRoot(selected.cookiesPath)) {
        continue
      }
      profilesAttempted += 1
      const read = readProfile(selected.cookiesPath, browser.family, site, nowMs)
      if (!read.ok) {
        continue
      }
      profilesRead += 1
      if (read.newest !== null && (!best || read.newest > best.newestCookieAt)) {
        best = {
          browserFamily: browser.family,
          browserLabel: browser.label,
          profileDirectory: directory,
          profileName:
            browser.profiles.find((profile) => profile.directory === directory)?.name ?? directory,
          newestCookieAt: read.newest
        }
      }
    }
  }
  if (profilesAttempted > 0 && profilesRead === 0) {
    throw new Error('Could not read any browser cookie database')
  }
  return best
}
