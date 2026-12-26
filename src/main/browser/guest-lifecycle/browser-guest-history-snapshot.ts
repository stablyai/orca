import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import type { History } from './browser-page-memory-state'

/** pageState restores scroll and form contents; it can hold typed secrets, so it stays in memory only. */
export function captureBrowserGuestHistory(guest: Electron.WebContents): History | null {
  const entries = redactBrowserHistorySnapshot(
    guest.navigationHistory
      .getAllEntries()
      .map((entry) => ({ url: entry.url, title: entry.title, pageState: entry.pageState }))
  )
  const index = guest.navigationHistory.getActiveIndex()
  return Number.isInteger(index) &&
    index >= 0 &&
    index < entries.length &&
    entries.every((e) => e.url)
    ? { entries, index }
    : null
}

/** Null when Chromium did not take the history (it only can before a guest's first load). */
export function startBrowserGuestHistoryRestore(
  guest: Electron.WebContents,
  history: History
): Promise<void> | null {
  if (guest.getURL() !== '') {
    return null
  }
  try {
    const restoring = guest.navigationHistory.restore(history)
    if (guest.getURL() !== '') {
      return restoring
    }
    void restoring.catch(() => {})
  } catch {
    // Fall through: the caller loads the page's address instead.
  }
  return null
}
