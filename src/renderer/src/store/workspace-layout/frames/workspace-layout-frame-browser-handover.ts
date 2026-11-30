import { noteStagedBrowserTabHandedToFrames } from '@/runtime/browser/creation/staged-browser-frame-handover'
import { transferRemoteBrowserPendingInitialOpen } from '@/components/browser-pane/stream-remote/remote-browser-initial-open'

/** Only what the handover reads of the store's browser pages and their handles. */
type BrowserPages = {
  browserPagesByWorkspace: Readonly<Record<string, readonly { id: string }[] | undefined>>
}
type BrowserRecords = BrowserPages & {
  remoteBrowserPageHandlesByPageId: Readonly<
    Record<string, { environmentId: string; remotePageId: string; staged?: boolean } | undefined>
  >
}

/** A dropped desktop-staged tab replaced by a server tab for the same page/workspace hands create ownership to frames (L284); one server’s page IDs suffice. */
export function noteFramesTakingOverStagedBrowserTabs(
  state: BrowserRecords,
  built: BrowserPages,
  droppedTabIds: readonly string[],
  drawnTabIds: ReadonlySet<string>
): void {
  if (droppedTabIds.length === 0) {
    return
  }
  // A frame's page id is the server's page id, which the staged handle names as its remote id.
  const drawnPageIds = new Set(
    [...drawnTabIds].flatMap((tabId) =>
      (built.browserPagesByWorkspace[tabId] ?? []).map((page) => page.id)
    )
  )
  // Skip dropped-page scans for closes, which draw no staged create’s page.
  if (
    !Object.values(state.remoteBrowserPageHandlesByPageId).some(
      (handle) => handle?.staged === true && drawnPageIds.has(handle.remotePageId)
    )
  ) {
    return
  }
  for (const tabId of droppedTabIds) {
    for (const page of state.browserPagesByWorkspace[tabId] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.staged === true && drawnPageIds.has(handle.remotePageId)) {
        noteStagedBrowserTabHandedToFrames(tabId, handle.remotePageId)
        // The frame row carries the server's page id; the open follows the page there.
        transferRemoteBrowserPendingInitialOpen(page.id, handle.remotePageId)
      }
    }
  }
}
