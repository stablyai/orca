import { join } from 'node:path'
import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { readForeignBrowserHistory } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { BrowserHistorySqliteFormat } from '../../foreign-sqlite-readers/browser-history-result'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'
import { translateMain } from '../../i18n/main-i18n'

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

export async function countBrowserHistory(
  browser: DetectedBrowser,
  rendererId: number
): Promise<number | undefined> {
  const source = await resolveHistorySource(browser)
  if (!source) {
    return undefined
  }
  const result = await readForeignBrowserHistory(source.dbPath, source.format, undefined, {
    rendererId,
    purpose: 'preview'
  })
  return result.status === 'count' ? result.count : undefined
}

export async function readBrowserHistory(
  browser: DetectedBrowser,
  rendererId: number
): Promise<BrowserHistoryReadResult> {
  const source = await resolveHistorySource(browser)
  if (!source) {
    return {
      ok: false,
      error: translateMain(
        'browser.import.historyUnsupported',
        'Browsing history import is not supported for {{browser}}.',
        { browser: browser.label }
      )
    }
  }
  const result = await readForeignBrowserHistory(source.dbPath, source.format, undefined, {
    rendererId,
    purpose: 'import'
  })
  switch (result.status) {
    case 'ok':
      return { ok: true, entries: result.entries, skippedCount: result.skippedCount }
    case 'missing':
      return {
        ok: false,
        error: translateMain(
          'browser.import.historyNotFound',
          'No browsing history found in {{browser}}.',
          { browser: browser.label }
        )
      }
    case 'locked':
      return {
        ok: false,
        error: translateMain(
          'browser.import.closeBrowserFirst',
          'Make sure {{browser}} is fully closed',
          { browser: browser.label }
        )
      }
    case 'permission-denied':
      return {
        ok: false,
        error: translateMain(
          'browser.import.historyPermissionDenied',
          'macOS denied access to {{browser}} history. Grant Full Disk Access to Orca in System Settings.',
          { browser: browser.label }
        )
      }
    case 'count':
    case 'error':
      return {
        ok: false,
        error: translateMain(
          'browser.import.historyReadFailed',
          'Could not read {{browser}} browsing history.',
          { browser: browser.label }
        )
      }
  }
}
