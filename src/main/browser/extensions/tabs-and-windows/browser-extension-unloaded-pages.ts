// Leaf so main-window readiness and eviction paths can track guest losses without importing the discarded-tab model.
/**
 * Pages whose guest went away. A closed page stays in the saved session until the renderer's next
 * write, so it is listed again only once a write still saves it or main explicitly evicts it.
 */
export const unloadedPageIds = new Set<string>()
const evictingPageIds = new Set<string>()

export function noteBrowserPageGuestGone(browserPageId: string): void {
  unloadedPageIds.add(browserPageId)
}

/** Marks a guest about to emit destroyed for eviction rather than tab closure. */
export function markBrowserPageGuestEvicting(browserPageId: string): void {
  evictingPageIds.add(browserPageId)
}

export function consumeBrowserPageGuestEvicting(browserPageId: string): boolean {
  return evictingPageIds.delete(browserPageId)
}

/** Main evicted or detached the guest while keeping the saved page; re-list it as discarded immediately. */
export function noteBrowserPageGuestEvicted(browserPageId: string): void {
  unloadedPageIds.delete(browserPageId)
}

/** Marks a guest retained across secondary-window teardown so its tab group transfers on destroy. */
export function retainBrowserPageGuestOnWindowClose(
  browserPageId: string,
  guest: Pick<Electron.WebContents, 'isDestroyed' | 'once'> | undefined
): void {
  if (guest && !guest.isDestroyed()) {
    evictingPageIds.add(browserPageId)
    guest.once('destroyed', () => {
      evictingPageIds.delete(browserPageId)
    })
  }
  unloadedPageIds.delete(browserPageId)
}

/** A restored renderer remounts from the saved session, so no guest loss there is a close. */
export function forgetBrowserPageGuestsGone(): void {
  unloadedPageIds.clear()
  evictingPageIds.clear()
}
