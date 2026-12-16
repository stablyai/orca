// Attach this desktop's saved webview pages to the desktop-only browser tabs a paired server's
// layout delivers whole, as main's own frames attach theirs.

import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedBrowserPage } from '../../../shared/workspace-session/workspace-session-state-types'

/**
 * The saved pages the server's record still lists, in its order. A page the server no longer lists
 * (replaced before the overlay saved its successor) would make the handover's repeat open refuse
 * with tab_exists. A record that lists no pages keeps them all.
 */
function pagesTheServerLists(
  saved: readonly PersistedBrowserPage[],
  serverPageIds: readonly string[] | undefined
): PersistedBrowserPage[] {
  if (!serverPageIds || serverPageIds.length === 0) {
    return [...saved]
  }
  const byId = new Map(saved.map((page) => [page.id, page]))
  return serverPageIds.flatMap((id) => {
    const page = byId.get(id)
    return page ? [page] : []
  })
}

/** A window that receives a desktop-only tab whole (startup, a returning group, a new window)
 *  draws its saved URL instead of a blank page that would then replace the saved one. */
export function withDesktopOverlayPages(
  layout: PublishedWorkspaceLayout,
  overlay: PureClientDesktopOverlay | null | undefined
): PublishedWorkspaceLayout {
  const savedByTab = overlay?.browserPagesByWorkspace
  if (!savedByTab) {
    return layout
  }
  let attached: Record<string, PersistedBrowserPage[]> | undefined
  for (const tab of layout.browserTabs) {
    const saved = savedByTab[tab.id]
    if (tab.clientHost?.desktopOnly !== true || !saved?.length) {
      continue
    }
    const pages = pagesTheServerLists(saved, tab.pageIds)
    if (pages.length === 0) {
      continue
    }
    attached ??= {}
    attached[tab.id] = pages.map((page) => ({ ...page, browserRuntimeEnvironmentId: null }))
  }
  return attached
    ? { ...layout, browserPagesByWorkspace: { ...layout.browserPagesByWorkspace, ...attached } }
    : layout
}

export type DesktopOverlayReader = () => PureClientDesktopOverlay | null

/** A paired server's frames carry no editor drafts; a layout a window receives whole carries the
 *  pages this desktop saved for its own tabs. */
export function desktopOverlayDrafts(read: DesktopOverlayReader) {
  return {
    attach: (_key: string, layout: PublishedWorkspaceLayout) =>
      withDesktopOverlayPages(layout, read()),
    forget: () => {},
    refilter: () => undefined,
    sync: () => {}
  }
}
