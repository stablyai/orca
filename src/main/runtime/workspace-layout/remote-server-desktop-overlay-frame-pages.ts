// Attach this desktop's saved webview pages to the desktop-only browser tabs a paired server's
// layout delivers whole, as main's own frames attach theirs.

import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlay
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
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

/** The profile this desktop chose for its own tab; the server's shell copy may be older. */
function withSavedProfile(
  tab: PublishedWorkspaceLayout['browserTabs'][number],
  meta: PureClientDesktopBrowserTabMeta | undefined
): PublishedWorkspaceLayout['browserTabs'][number] {
  if (meta?.sessionProfileId === undefined && meta?.sessionPartition === undefined) {
    return tab
  }
  return {
    ...tab,
    ...(meta.sessionProfileId !== undefined ? { sessionProfileId: meta.sessionProfileId } : {}),
    ...(meta.sessionPartition !== undefined ? { sessionPartition: meta.sessionPartition } : {})
  }
}

/**
 * A window that receives a desktop-only tab whole (startup, a returning group, a new window) draws
 * the page this desktop saved, in the profile it saved, instead of a blank page that would then
 * replace the saved one. Pages the server itself lists for such a tab are dropped: only this
 * desktop decides where its own webview goes.
 */
export function withDesktopOverlayPages(
  layout: PublishedWorkspaceLayout,
  overlay: PureClientDesktopOverlay | null | undefined
): PublishedWorkspaceLayout {
  const serverPages = layout.browserPagesByWorkspace
  let pagesByTab: Record<string, PersistedBrowserPage[]> | undefined
  let tabsChanged = false
  const browserTabs = layout.browserTabs.map((tab) => {
    if (tab.clientHost?.desktopOnly !== true) {
      return tab
    }
    const saved = overlay?.browserPagesByWorkspace?.[tab.id]
    const pages = saved?.length ? pagesTheServerLists(saved, tab.pageIds) : []
    if (pages.length === 0) {
      if (serverPages && tab.id in serverPages) {
        pagesByTab ??= { ...serverPages }
        delete pagesByTab[tab.id]
      }
      return tab
    }
    pagesByTab ??= { ...serverPages }
    pagesByTab[tab.id] = pages.map((page) => ({ ...page, browserRuntimeEnvironmentId: null }))
    const withProfile = withSavedProfile(tab, overlay?.browserTabMetaByWorkspace?.[tab.id])
    tabsChanged ||= withProfile !== tab
    return withProfile
  })
  if (!pagesByTab && !tabsChanged) {
    return layout
  }
  return {
    ...layout,
    ...(tabsChanged ? { browserTabs } : {}),
    ...(pagesByTab ? { browserPagesByWorkspace: pagesByTab } : {})
  }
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
