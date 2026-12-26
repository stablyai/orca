import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserPageAnnotation } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { normalizeBrowserHistoryEntries } from '../../../../../../shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '../../../../../../shared/workspace-session/workspace-doc-history'
import type { WorkspaceVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import { mirrorWorkspaceFromActivePage, normalizeUrl } from '../pages/browser-page-records'
import {
  buildRestoredRemoteBrowserPageHandles,
  getFallbackTabTypeForWorktree
} from '../hosts/browser-host-state'

/** The browser state a stored session restores, given what the earlier hydration steps wrote. */
export function projectHydratedBrowserSession(
  s: Pick<
    AppState,
    | 'activeWorktreeId'
    | 'activeTabType'
    | 'activeTabTypeByWorktree'
    | 'openFiles'
    | 'tabsByWorktree'
  >,
  session: WorkspaceSessionState,
  validWorktreeIds: ReadonlySet<string>,
  /** A workspace with no remembered browser tab keeps none, instead of restoring its first. */
  options: {
    unchosenStaysUnset?: true
    /** A tab another desktop hosts is that desktop's (or its client row's), never a blank tab here. */
    skipsHostedTabs?: true
  } = {}
) {
  const browserTabsByWorktree: Record<string, BrowserWorkspace[]> = {}
  const browserPagesByWorkspace: Record<string, BrowserPage[]> = {}
  const browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]> = {}
  for (const [worktreeId, tabs] of Object.entries(session.browserTabsByWorktree ?? {})) {
    if (!validWorktreeIds.has(worktreeId)) {
      continue
    }
    const hydratedTabs: BrowserWorkspace[] = []
    for (const tab of tabs) {
      const storedPages = session.browserPagesByWorkspace?.[tab.id]
      if (options.skipsHostedTabs && isHostedByAnotherDesktop(tab, storedPages)) {
        continue
      }
      const pages = hydrateBrowserPages(tab, worktreeId, storedPages, browserAnnotationsByPageId)
      browserPagesByWorkspace[tab.id] = pages
      hydratedTabs.push(hydrateBrowserTab(tab, pages))
    }
    if (hydratedTabs.length > 0) {
      browserTabsByWorktree[worktreeId] = hydratedTabs
    }
  }

  const { activeWorktreeId } = s
  const activeBrowserTabIdByWorktree = restoreActiveBrowserTabs(
    session.activeBrowserTabIdByWorktree ?? {},
    browserTabsByWorktree,
    browserPagesByWorkspace,
    options.unchosenStaysUnset === true
  )
  const activeBrowserTabId =
    (activeWorktreeId && activeBrowserTabIdByWorktree[activeWorktreeId]) || null
  const fallbackTabType = (worktreeId: string): WorkspaceVisibleTabType =>
    getFallbackTabTypeForWorktree(worktreeId, s.openFiles, s.tabsByWorktree, browserTabsByWorktree)

  const activeTabTypeByWorktree = { ...s.activeTabTypeByWorktree }
  for (const worktreeId of validWorktreeIds) {
    const hasBrowserTabs = Object.hasOwn(browserTabsByWorktree, worktreeId)
    const current = activeTabTypeByWorktree[worktreeId]
    if (!current && hasBrowserTabs && session.activeTabTypeByWorktree?.[worktreeId] === 'browser') {
      activeTabTypeByWorktree[worktreeId] = 'browser'
    } else if (current === 'browser' && !hasBrowserTabs) {
      activeTabTypeByWorktree[worktreeId] = fallbackTabType(worktreeId)
    }
  }

  const resolveActiveTabType = (): WorkspaceVisibleTabType => {
    if (!activeWorktreeId) {
      return s.activeTabType
    }
    const restored = activeTabTypeByWorktree[activeWorktreeId]
    const canShowRestored =
      (restored === 'browser' && activeBrowserTabId !== null) ||
      (restored === 'editor' && s.openFiles.some((file) => file.worktreeId === activeWorktreeId))
    return canShowRestored ? restored : fallbackTabType(activeWorktreeId)
  }

  return {
    browserTabsByWorktree,
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree,
    activeBrowserTabId,
    activeTabTypeByWorktree,
    activeTabType: resolveActiveTabType(),
    remoteBrowserPageHandlesByPageId:
      buildRestoredRemoteBrowserPageHandles(browserPagesByWorkspace),
    browserCertificateFailuresByPageId: {},
    browserAnnotationsByPageId,
    browserAnnotationMarkerIdsByPageId: {},
    browserUrlHistory: normalizeBrowserHistoryEntries(session.browserUrlHistory ?? []),
    workspaceDocHistory: normalizeWorkspaceDocHistoryEntries(session.workspaceDocHistory ?? []),
    // Restore undelivered closes before rows or relaunch silently resurrects the pages they hide.
    clientHostedBrowserCloseIntentsByEnvironment:
      session.clientHostedBrowserCloseIntentsByEnvironment ?? {}
  }
}

/** A tab this desktop keeps to itself, with its own pages stored, is not another desktop's. */
function isHostedByAnotherDesktop(
  tab: BrowserWorkspace,
  storedPages: readonly PersistedBrowserPage[] | undefined
): boolean {
  if (!tab.clientHost) {
    return false
  }
  const isBackedHere =
    tab.clientHost.desktopOnly === true &&
    storedPages !== undefined &&
    storedPages.length > 0 &&
    storedPages.every((page) => page.browserRuntimeEnvironmentId === null)
  return !isBackedHere
}

function hydrateBrowserPages(
  tab: BrowserWorkspace,
  worktreeId: string,
  storedPages: PersistedBrowserPage[] | undefined,
  annotationsByPageId: Record<string, BrowserPageAnnotation[]>
): BrowserPage[] {
  // Salvage can leave an empty page array; hydrate it like a missing array.
  const persistedPages = storedPages?.length ? storedPages : [pageFromTabChrome(tab, worktreeId)]
  return persistedPages.map((page) => {
    // Why: in-memory hydration callers can bypass the persistence schema's unknown-key stripping.
    const { allowWindowClose: _legacyAllowWindowClose, ...savedPage } = page as typeof page & {
      allowWindowClose?: boolean
    }
    // The store keeps a page's unsent notes beside its record, not on it.
    const { annotations, ...persistedPage } = savedPage
    if (annotations?.length) {
      annotationsByPageId[page.id] = annotations
    }
    return {
      ...persistedPage,
      workspaceId: tab.id,
      worktreeId,
      // Reassert creation’s URL fence for old/handwritten sessions; persisted grants died with their originating process.
      url: page.docLocation ? ORCA_BROWSER_BLANK_URL : normalizeUrl(page.url),
      loading: false,
      loadError: page.loadError ?? null,
      ...(tab.clientHost?.desktopOnly && persistedPage.browserRuntimeEnvironmentId === undefined
        ? { browserRuntimeEnvironmentId: null }
        : {})
    }
  })
}

/** Rebuilds a tab's only page from the tab itself when none was stored. */
function pageFromTabChrome(tab: BrowserWorkspace, worktreeId: string): PersistedBrowserPage {
  return {
    // A frame names the page before its record lands; keep that id stable.
    id: tab.activePageId ?? tab.pageIds?.[0] ?? createBrowserUuid(),
    workspaceId: tab.id,
    worktreeId,
    url: normalizeUrl(tab.url),
    title: tab.title,
    loading: false,
    faviconUrl: tab.faviconUrl ?? null,
    canGoBack: tab.canGoBack,
    canGoForward: tab.canGoForward,
    loadError: tab.loadError ?? null,
    createdAt: tab.createdAt,
    ...(tab.clientHost?.desktopOnly ? { browserRuntimeEnvironmentId: null } : {}),
    // Salvaged-away page arrays recover document identity from tab chrome or restore blank New Tabs beneath stale labels.
    docLocation: tab.docLocation ?? null
  } satisfies BrowserPage
}

function hydrateBrowserTab(tab: BrowserWorkspace, pages: BrowserPage[]): BrowserWorkspace {
  const activePage = pages.find((page) => page.id === tab.activePageId) ?? pages[0]
  return mirrorWorkspaceFromActivePage(
    { ...tab, activePageId: activePage?.id ?? null, pageIds: pages.map((page) => page.id) },
    pages
  )
}

function restoreActiveBrowserTabs(
  persistedActiveIds: Record<string, string | null | undefined>,
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>,
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  unchosenStaysUnset: boolean
): Record<string, string | null> {
  const activeIds: Record<string, string | null> = {}
  for (const [worktreeId, tabs] of Object.entries(browserTabsByWorktree)) {
    const persistedId = persistedActiveIds[worktreeId]
    if (persistedId) {
      const isRestored = Object.hasOwn(browserPagesByWorkspace, persistedId)
      activeIds[worktreeId] = isRestored ? persistedId : tabs[0].id
    } else {
      activeIds[worktreeId] = unchosenStaysUnset ? null : tabs[0].id
    }
  }
  return activeIds
}
