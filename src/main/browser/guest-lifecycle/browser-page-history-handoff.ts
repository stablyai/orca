import { pages } from './browser-page-memory-state'
import { reserveBrowserPageDiscard } from './browser-page-memory'

/** Keeps a page's back/forward history across a renderer handoff: its guest is retired and the page now belongs to `rendererId`, so the old renderer's teardown cannot forget it. */
export function handBrowserPageHistoryToRenderer(
  pageId: string,
  guest: Electron.WebContents,
  rendererId: number
): boolean {
  if (!reserveBrowserPageDiscard(pageId, guest)) {
    return false
  }
  const page = pages.get(pageId)
  if (page) {
    page.rendererId = rendererId
  }
  return true
}
