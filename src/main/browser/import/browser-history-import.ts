import { join } from 'node:path'
import type { BrowserHistoryEntry } from '../../../shared/browser/workspaces/browser-workspace-types'
import { readForeignBrowserHistory } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { BrowserHistorySqliteFormat } from '../../foreign-sqlite-readers/browser-history-result'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'

export type BrowserHistoryReadResult =
  | { ok: true; entries: BrowserHistoryEntry[]; skippedCount: number }
  | { ok: false; error: string }

async function resolveHistorySource(
  browser: DetectedBrowser
): Promise<{ dbPath: string; format: BrowserHistorySqliteFormat } | null> {
  if (browser.family === 'firefox') {
    const folder = browser.profileFolders?.get(browser.selectedProfile)
    return folder ? { dbPath: join(folder, 'places.sqlite'), format: 'firefox' } : null
  }
  if (browser.family === 'safari') {
    const home = process.env.HOME ?? ''
    return home ? { dbPath: join(home, 'Library', 'Safari', 'History.db'), format: 'safari' } : null
  }
  const def = CHROMIUM_BROWSERS.find((entry) => entry.family === browser.family)
  const root = def ? (browser.rootPath ?? (await browserRootPath(def))) : null
  if (!def || !root || !isSafeBrowserProfileDirectory(browser.selectedProfile)) {
    return null
  }
  return { dbPath: join(root, browser.selectedProfile, 'History'), format: 'chromium' }
}

export async function readBrowserHistory(
  browser: DetectedBrowser
): Promise<BrowserHistoryReadResult> {
  const source = await resolveHistorySource(browser)
  if (!source) {
    return { ok: false, error: `Browsing history import is not supported for ${browser.label}.` }
  }
  const result = await readForeignBrowserHistory(source.dbPath, source.format)
  switch (result.status) {
    case 'ok':
      return { ok: true, entries: result.entries, skippedCount: result.skippedCount }
    case 'missing':
      return { ok: false, error: `No browsing history found in ${browser.label}.` }
    case 'locked':
      return { ok: false, error: `Make sure ${browser.label} is fully closed` }
    case 'permission-denied':
      return {
        ok: false,
        error: `macOS denied access to ${browser.label} history. Grant Full Disk Access to Orca in System Settings.`
      }
    case 'error':
      return { ok: false, error: `Could not read ${browser.label} browsing history.` }
  }
}
