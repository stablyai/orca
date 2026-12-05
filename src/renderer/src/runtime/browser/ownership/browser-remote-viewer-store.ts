// Track streaming separately from driving: passive viewers hold no presence lock but still need painting to keep Chromium producing frames.

const remotelyViewedPageIds = new Set<string>()

type BrowserRemoteViewerChangeListener = (browserPageId: string) => void
const changeListeners = new Set<BrowserRemoteViewerChangeListener>()
const snapshotListeners = new Set<() => void>()
let version = 0

export function onBrowserRemoteViewerChange(
  listener: BrowserRemoteViewerChangeListener
): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

export function subscribeBrowserRemoteViewerSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => {
    snapshotListeners.delete(listener)
  }
}

export function getBrowserRemoteViewerSnapshot(): number {
  return version
}

function notifyChange(browserPageId: string): void {
  version += 1
  for (const listener of changeListeners) {
    listener(browserPageId)
  }
  for (const listener of snapshotListeners) {
    listener()
  }
}

export function setRemoteViewersForBrowserPage(
  browserPageId: string,
  hasRemoteViewers: boolean
): void {
  if (hasRemoteViewers) {
    remotelyViewedPageIds.add(browserPageId)
  } else {
    remotelyViewedPageIds.delete(browserPageId)
  }
  notifyChange(browserPageId)
}

export function isBrowserPageRemotelyViewed(browserPageId: string): boolean {
  return remotelyViewedPageIds.has(browserPageId)
}

export function hasRemoteViewerForAnyBrowserPage(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  return browserPageIds.some((pageId) => Boolean(pageId && isBrowserPageRemotelyViewed(pageId)))
}

export function getBrowserRemotelyViewedPageIds(
  browserPageIds: readonly (string | null | undefined)[]
): Set<string> {
  const viewed = new Set<string>()
  for (const pageId of browserPageIds) {
    if (pageId && isBrowserPageRemotelyViewed(pageId)) {
      viewed.add(pageId)
    }
  }
  return viewed
}

export function hydrateBrowserRemoteViewerPages(browserPageIds: readonly string[]): void {
  // Notify pages gaining OR losing viewer state after late hydration, including panes already mounted.
  const affectedPageIds = new Set(remotelyViewedPageIds)
  remotelyViewedPageIds.clear()
  for (const browserPageId of browserPageIds) {
    affectedPageIds.add(browserPageId)
    remotelyViewedPageIds.add(browserPageId)
  }
  if (affectedPageIds.size === 0) {
    return
  }
  version += 1
  for (const browserPageId of affectedPageIds) {
    for (const listener of changeListeners) {
      listener(browserPageId)
    }
  }
  for (const listener of snapshotListeners) {
    listener()
  }
}
