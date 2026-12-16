import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import '../../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserPageAnnotation } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { normalizeBrowserHistoryEntries } from '../../../../../../shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '../../../../../../shared/workspace-session/workspace-doc-history'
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
  const persistedTabsByWorktree = session.browserTabsByWorktree ?? {}
  const persistedPagesByWorkspace = session.browserPagesByWorkspace ?? {}
  const persistedActiveBrowserTabIdByWorktree = session.activeBrowserTabIdByWorktree ?? {}
  const persistedActiveTabTypeByWorktree = session.activeTabTypeByWorktree ?? {}
  const browserTabsByWorktree: Record<string, BrowserWorkspace[]> = {}
  const browserPagesByWorkspace: Record<string, BrowserPage[]> = {}
  const browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]> = {}

  for (const [worktreeId, tabs] of Object.entries(persistedTabsByWorktree)) {
    if (!validWorktreeIds.has(worktreeId)) {
      continue
    }
    const hydratedTabs: BrowserWorkspace[] = []
    for (const tab of tabs) {
      if (options.skipsHostedTabs && tab.clientHost) {
        continue
      }
      // Salvage can leave an empty page array; hydrate it like a missing array.
      const storedPages = persistedPagesByWorkspace[tab.id]
      const desktopOnly = tab.clientHost?.desktopOnly === true
      const persistedPages: PersistedBrowserPage[] = storedPages?.length
        ? storedPages
        : [
            {
              // A frame names the page before its record lands; keep that id stable.
              id: tab.activePageId ?? tab.pageIds?.[0] ?? createBrowserUuid(),
              workspaceId: tab.id,
              worktreeId,
              // The server never chooses where this desktop's webview goes: its shell URL is not ours.
              url: desktopOnly ? ORCA_BROWSER_BLANK_URL : normalizeUrl(tab.url),
              title: tab.title,
              loading: false,
              faviconUrl: tab.faviconUrl ?? null,
              canGoBack: tab.canGoBack,
              canGoForward: tab.canGoForward,
              loadError: tab.loadError ?? null,
              createdAt: tab.createdAt,
              // Salvaged-away page arrays recover document identity from tab chrome or restore blank New Tabs beneath stale labels.
              docLocation: tab.docLocation ?? null
            } satisfies BrowserPage
          ]
      const nextPages = persistedPages.map((page) => {
        // Why: in-memory hydration callers can bypass the persistence schema's unknown-key stripping.
        const { allowWindowClose: _legacyAllowWindowClose, ...savedPage } = page as typeof page & {
          allowWindowClose?: boolean
        }
        // The store keeps a page's unsent notes beside its record, not on it.
        const { annotations, ...persistedPage } = savedPage
        if (annotations?.length) {
          browserAnnotationsByPageId[page.id] = annotations
        }
        // Reassert creation’s URL fence for old/handwritten sessions; persisted grants died with their originating process.
        const url = page.docLocation ? ORCA_BROWSER_BLANK_URL : normalizeUrl(page.url)
        return {
          ...persistedPage,
          workspaceId: tab.id,
          worktreeId,
          // A desktop-only tab's pages run in this desktop's webview; unset would mean the workspace's host.
          ...(desktopOnly ? { browserRuntimeEnvironmentId: null } : {}),
          // A blank stand-in for a desktop-only page this window has no record of must not replace the one saved.
          ...(desktopOnly && !storedPages?.length && !page.docLocation
            ? { shellFallbackUrl: url }
            : {}),
          url,
          loading: false,
          loadError: page.loadError ?? null
        }
      })
      browserPagesByWorkspace[tab.id] = nextPages
      hydratedTabs.push(
        mirrorWorkspaceFromActivePage(
          {
            ...tab,
            activePageId: nextPages.some((page) => page.id === tab.activePageId)
              ? (tab.activePageId ?? nextPages[0]?.id ?? null)
              : (nextPages[0]?.id ?? null),
            pageIds: nextPages.map((page) => page.id)
          },
          nextPages
        )
      )
    }
    if (hydratedTabs.length > 0) {
      browserTabsByWorktree[worktreeId] = hydratedTabs
    }
  }

  const validBrowserTabIds = new Set(
    Object.values(browserTabsByWorktree)
      .flat()
      .map((tab) => tab.id)
  )

  const activeBrowserTabIdByWorktree: Record<string, string | null> = {}
  for (const [worktreeId, tabs] of Object.entries(browserTabsByWorktree)) {
    const persistedTabId = persistedActiveBrowserTabIdByWorktree[worktreeId]
    activeBrowserTabIdByWorktree[worktreeId] =
      persistedTabId && validBrowserTabIds.has(persistedTabId)
        ? persistedTabId
        : !persistedTabId && options.unchosenStaysUnset
          ? null
          : (tabs[0]?.id ?? null)
  }

  const activeWorktreeId = s.activeWorktreeId
  const activeBrowserTabId =
    activeWorktreeId && activeBrowserTabIdByWorktree[activeWorktreeId]
      ? activeBrowserTabIdByWorktree[activeWorktreeId]
      : null

  const nextActiveTabTypeByWorktree = { ...s.activeTabTypeByWorktree }
  for (const worktreeId of validWorktreeIds) {
    const hasBrowserTabs = (browserTabsByWorktree[worktreeId] ?? []).length > 0
    if (
      persistedActiveTabTypeByWorktree[worktreeId] === 'browser' &&
      hasBrowserTabs &&
      !nextActiveTabTypeByWorktree[worktreeId]
    ) {
      nextActiveTabTypeByWorktree[worktreeId] = 'browser'
      continue
    }
    if (nextActiveTabTypeByWorktree[worktreeId] === 'browser' && !hasBrowserTabs) {
      nextActiveTabTypeByWorktree[worktreeId] = getFallbackTabTypeForWorktree(
        worktreeId,
        s.openFiles,
        s.tabsByWorktree,
        browserTabsByWorktree
      )
    }
  }

  const activeTabType = (() => {
    if (!activeWorktreeId) {
      return s.activeTabType
    }
    const restoredTabType = nextActiveTabTypeByWorktree[activeWorktreeId]
    if (restoredTabType === 'browser' && activeBrowserTabId) {
      return 'browser'
    }
    if (
      restoredTabType === 'editor' &&
      s.openFiles.some((file) => file.worktreeId === activeWorktreeId)
    ) {
      return 'editor'
    }
    return getFallbackTabTypeForWorktree(
      activeWorktreeId,
      s.openFiles,
      s.tabsByWorktree,
      browserTabsByWorktree
    )
  })()

  return {
    browserTabsByWorktree,
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree,
    activeBrowserTabId,
    activeTabTypeByWorktree: nextActiveTabTypeByWorktree,
    activeTabType,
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
