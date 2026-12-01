import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import { pages } from './browser-page-memory-state'

/**
 * Keeps a page's back/forward history for its next guest when the page moves between renderers.
 * Unlike an idle discard this ignores agent claims and an attached debugger: the guest is going
 * away regardless, and refusing here is what silently dropped history for agent-driven pages.
 * `rendererId` re-owns the page now, so the old renderer's teardown cannot forget it.
 */
export function captureBrowserPageHistoryForHandoff(
  pageId: string,
  guest: Electron.WebContents,
  rendererId?: number
): boolean {
  const page = pages.get(pageId)
  if (!page || page.guest !== guest || guest.isDestroyed()) {
    return false
  }
  try {
    // pageState restores scroll and form contents; it can hold typed secrets, so it stays in memory only.
    const entries = redactBrowserHistorySnapshot(
      guest.navigationHistory
        .getAllEntries()
        .map((entry) => ({ url: entry.url, title: entry.title, pageState: entry.pageState }))
    )
    const index = guest.navigationHistory.getActiveIndex()
    if (
      !entries.length ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= entries.length ||
      entries.some((entry) => !entry.url)
    ) {
      return false
    }
    page.history = { entries, index }
  } catch {
    return false
  }
  if (rendererId !== undefined) {
    page.rendererId = rendererId
  }
  return true
}
