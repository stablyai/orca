// This desktop's own (desktop-only) browser tabs on a paired server: every frame a window receives
// carries the pages and profile this desktop saved for them, never ones the server lists.

import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { createWindowShareFrames } from '../terminal/surface/window-layout-share-frames'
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

type BrowserTab = PublishedWorkspaceLayout['browserTabs'][number]
type PagesByTab = NonNullable<PublishedWorkspaceLayout['browserPagesByWorkspace']>

/** The profile this desktop saved for its own tab, or none: the server's shell copy never picks
 *  the session this desktop's webview runs in. */
function withDesktopProfile(
  tab: BrowserTab,
  meta: PureClientDesktopBrowserTabMeta | undefined
): BrowserTab {
  const sessionProfileId = meta?.sessionProfileId
  const sessionPartition = meta?.sessionPartition
  if (tab.sessionProfileId === sessionProfileId && tab.sessionPartition === sessionPartition) {
    return tab
  }
  const { sessionProfileId: _serverProfile, sessionPartition: _serverPartition, ...shell } = tab
  return {
    ...shell,
    ...(sessionProfileId !== undefined ? { sessionProfileId } : {}),
    ...(sessionPartition !== undefined ? { sessionPartition } : {})
  }
}

/**
 * Only this desktop decides what its own (desktop-only) tabs show: each gets the pages this desktop
 * saved for it, in the profile it saved, and nothing the server lists. With nothing saved the
 * renderer draws a blank stand-in that cannot replace the saved page. `pages` undefined: the frame
 * does not carry the page map, so only the tabs change.
 */
function guardDesktopOnlyTabs(
  tabs: readonly BrowserTab[],
  pages: PagesByTab | undefined,
  overlay: PureClientDesktopOverlay | null | undefined
): { tabs: BrowserTab[] | undefined; pages: PagesByTab | undefined } {
  let nextPages: PagesByTab | undefined
  let tabsChanged = false
  const nextTabs = tabs.map((tab) => {
    if (tab.clientHost?.desktopOnly !== true) {
      return tab
    }
    if (pages) {
      const saved = overlay?.browserPagesByWorkspace?.[tab.id]
      const kept = saved?.length ? pagesTheServerLists(saved, tab.pageIds) : []
      if (kept.length > 0) {
        nextPages ??= { ...pages }
        nextPages[tab.id] = kept.map((page) => ({ ...page, browserRuntimeEnvironmentId: null }))
      } else if (tab.id in pages) {
        nextPages ??= { ...pages }
        delete nextPages[tab.id]
      }
    }
    const guarded = withDesktopProfile(tab, overlay?.browserTabMetaByWorkspace?.[tab.id])
    tabsChanged ||= guarded !== tab
    return guarded
  })
  return { tabs: tabsChanged ? nextTabs : undefined, pages: nextPages }
}

/** A window that receives a desktop-only tab whole (startup, a returning group, a new window)
 *  draws the page this desktop saved instead of a blank page that would then replace it. */
export function withDesktopOverlayPages(
  layout: PublishedWorkspaceLayout,
  overlay: PureClientDesktopOverlay | null | undefined
): PublishedWorkspaceLayout {
  const guarded = guardDesktopOnlyTabs(
    layout.browserTabs,
    layout.browserPagesByWorkspace ?? {},
    overlay
  )
  if (!guarded.tabs && !guarded.pages) {
    return layout
  }
  return {
    ...layout,
    ...(guarded.tabs ? { browserTabs: guarded.tabs } : {}),
    ...(guarded.pages ? { browserPagesByWorkspace: guarded.pages } : {})
  }
}

/**
 * The same guard for a records update: tab rows it sets, and the workspace fields' page map when
 * it replaces them. Which tabs are desktop-only comes from the rows it sets and the layout the
 * update produced (`shown`).
 */
export function withDesktopOverlayRecords(
  change: WorkspaceLayoutRecordChange | null,
  overlay: PureClientDesktopOverlay | null | undefined,
  shown: PublishedWorkspaceLayout | undefined
): WorkspaceLayoutRecordChange | null {
  // A whole layout was already guarded when the window's share of it was cut (attach).
  if (change?.change !== 'records') {
    return change
  }
  const setTabs = change.browserTabs?.set ?? []
  const fieldPages = change.workspace?.browserPagesByWorkspace
  const rowTabs = guardDesktopOnlyTabs(setTabs, undefined, overlay).tabs
  let workspace = change.workspace
  if (fieldPages) {
    const byId = new Map((shown?.browserTabs ?? []).map((tab) => [tab.id, tab]))
    for (const tab of setTabs) {
      byId.set(tab.id, tab)
    }
    const pages = guardDesktopOnlyTabs([...byId.values()], fieldPages, overlay).pages
    workspace = pages && workspace ? { ...workspace, browserPagesByWorkspace: pages } : workspace
  }
  if (!rowTabs && workspace === change.workspace) {
    return change
  }
  return {
    ...change,
    ...(rowTabs ? { browserTabs: { ...change.browserTabs, set: rowTabs } } : {}),
    ...(workspace ? { workspace } : {})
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

type ShareFrames = ReturnType<typeof createWindowShareFrames>

/** One window's share frames for a paired server: whole layouts and records updates both carry
 *  this desktop's own tabs as it saved them. */
export function desktopGuardedShareFrames(
  params: Omit<Parameters<typeof createWindowShareFrames>[0], 'drafts'>,
  read: DesktopOverlayReader
): ShareFrames {
  const frames = createWindowShareFrames({ ...params, drafts: desktopOverlayDrafts(read) })
  // A window drawing part of a workspace guards only the browser tabs its part holds.
  const heldHere = (key: string): PublishedWorkspaceLayout | undefined => {
    const full = params.getShownLayout(key)
    const held = params.groups.browserTabsOf(key)
    return full && held
      ? { ...full, browserTabs: full.browserTabs.filter((tab) => held.has(tab.id)) }
      : full
  }
  const guard = (change: WorkspaceLayoutRecordChange | null) =>
    change ? withDesktopOverlayRecords(change, read(), heldHere(change.key)) : null
  return {
    ...frames,
    project: (change) => guard(frames.project(change)),
    ownerChange: (key, share, layout) => guard(frames.ownerChange(key, share, layout))
  }
}
