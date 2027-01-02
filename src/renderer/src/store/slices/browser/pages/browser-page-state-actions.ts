import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { discardKagiPrivateInitialNavigation } from '@/lib/browser/kagi-private-initial-navigation'
import type { BrowserSlice } from '../browser-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import {
  assignBrowserPageLoadingOwner,
  preserveBrowserPageLoadingOwner,
  revokeBrowserPageLoadingOwner
} from '@/lib/browser/browser-page-loading-ownership'
import { ORCA_BROWSER_BLANK_URL } from '#shared/browser/browser-blank-page'
import { forwardConversionAfterNavigation } from './browser-page-conversion'
import {
  browserWorkspaceMirrorFieldsEqual,
  findPage,
  findWorkspace,
  mirrorWorkspaceFromActivePage,
  normalizeBrowserTitle,
  normalizeUrl
} from './browser-page-records'
import { normalizeBrowserHistoryUrl } from '#shared/workspace-session/workspace-session-browser-history'
import {
  linkRecordWrite,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import {
  browserCertificateFailureEqual,
  browserPageEqual
} from '@/runtime/web-session-tabs-sync/snapshots/state-equality-tabs'

// Navigation and page-state writes replace one workspace's browser bucket. Naming it in the record's
// change journal lets journal readers (the bot sidebar attention reader) skip a scan of every
// browser workspace; the spread keeps surviving keys in order, as linkRecordWrite requires.
export function createBrowserPageStateActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  | 'updateBrowserTabPageState'
  | 'updateBrowserPageState'
  | 'setBrowserPageCertificateFailure'
  | 'setBrowserTabUrl'
  | 'setBrowserPageUrl'
> {
  return {
    updateBrowserTabPageState: (pageId, updates, loadingOwner) =>
      get().updateBrowserPageState(pageId, updates, loadingOwner),

    updateBrowserPageState: (pageId, updates, loadingOwner) => {
      updates = redactBrowserMetadata(updates)
      set((s) => {
        const page = findPage(s.browserPagesByWorkspace, pageId)
        if (!page) {
          return s
        }
        const workspace = findWorkspace(s.browserTabsByWorktree, page.workspaceId)
        if (!workspace) {
          return s
        }
        const nextPage = {
          ...page,
          convertedTo: forwardConversionAfterNavigation(page, updates),
          title:
            updates.title === undefined
              ? page.title
              : normalizeBrowserTitle(updates.title, page.url, page.docLocation),
          loading: updates.loading ?? page.loading,
          faviconUrl: updates.faviconUrl === undefined ? page.faviconUrl : updates.faviconUrl,
          canGoBack: updates.canGoBack ?? page.canGoBack,
          canGoForward: updates.canGoForward ?? page.canGoForward,
          loadError: updates.loadError === undefined ? page.loadError : updates.loadError
        }
        const unifiedTabs = s.unifiedTabsByWorktree[workspace.worktreeId] ?? []
        const unifiedIndex =
          workspace.activePageId === pageId && updates.title !== undefined
            ? unifiedTabs.findIndex(
                (entry) => entry.contentType === 'browser' && entry.entityId === workspace.id
              )
            : -1
        const unifiedLabelNeedsRepair =
          unifiedIndex !== -1 && unifiedTabs[unifiedIndex]?.label !== nextPage.title
        const pageStateUnchanged =
          nextPage.convertedTo === page.convertedTo && browserPageEqual(nextPage, page)
        if (updates.loading === undefined) {
          preserveBrowserPageLoadingOwner(page, pageStateUnchanged ? page : nextPage)
        } else {
          assignBrowserPageLoadingOwner(page, pageStateUnchanged ? page : nextPage, loadingOwner)
        }
        const currentPages = s.browserPagesByWorkspace[workspace.id] ?? []
        const mirroredWorkspace = pageStateUnchanged
          ? mirrorWorkspaceFromActivePage(workspace, currentPages)
          : null
        const workspaceNeedsRepair =
          mirroredWorkspace !== null &&
          !browserWorkspaceMirrorFieldsEqual(workspace, mirroredWorkspace)
        if (pageStateUnchanged && !unifiedLabelNeedsRepair && !workspaceNeedsRepair) {
          return s
        }
        if (pageStateUnchanged) {
          const nextState: Partial<AppState> = {}
          if (workspaceNeedsRepair && mirroredWorkspace) {
            nextState.browserTabsByWorktree = {
              ...s.browserTabsByWorktree,
              [workspace.worktreeId]: (s.browserTabsByWorktree[workspace.worktreeId] ?? []).map(
                (tab) => (tab.id === workspace.id ? mirroredWorkspace : tab)
              )
            }
            linkRecordWrite(nextState.browserTabsByWorktree, s.browserTabsByWorktree, [
              workspace.worktreeId
            ])
          }
          if (unifiedLabelNeedsRepair) {
            nextState.unifiedTabsByWorktree = replaceTabBuckets(s.unifiedTabsByWorktree, [
              [
                workspace.worktreeId,
                unifiedTabs.map((entry, index) =>
                  index === unifiedIndex ? { ...entry, label: nextPage.title } : entry
                )
              ]
            ])
          }
          return nextState
        }
        const nextPages = currentPages.map((entry) => (entry.id === pageId ? nextPage : entry))
        const nextWorkspace = mirrorWorkspaceFromActivePage(workspace, nextPages)
        const browserPagesByWorkspace = {
          ...s.browserPagesByWorkspace,
          [workspace.id]: nextPages
        }
        const nextState: Partial<AppState> = { browserPagesByWorkspace }
        linkRecordWrite(browserPagesByWorkspace, s.browserPagesByWorkspace, [workspace.id])
        // Leaving for another site clears the tab's icon while page.url is still the page being left.
        if (updates.faviconUrl && updates.faviconUrl !== page.faviconUrl) {
          const normalizedPageUrl = normalizeBrowserHistoryUrl(page.url)
          const historyIndex = s.browserUrlHistory.findIndex(
            (entry) => entry.normalizedUrl === normalizedPageUrl
          )
          const historyEntry = s.browserUrlHistory[historyIndex]
          if (historyEntry && historyEntry.faviconUrl !== updates.faviconUrl) {
            nextState.browserUrlHistory = s.browserUrlHistory.map((entry, index) =>
              index === historyIndex ? { ...entry, faviconUrl: updates.faviconUrl } : entry
            )
          }
        }
        if (!browserWorkspaceMirrorFieldsEqual(workspace, nextWorkspace)) {
          nextState.browserTabsByWorktree = {
            ...s.browserTabsByWorktree,
            [workspace.worktreeId]: (s.browserTabsByWorktree[workspace.worktreeId] ?? []).map(
              (tab) => (tab.id === workspace.id ? nextWorkspace : tab)
            )
          }
          linkRecordWrite(nextState.browserTabsByWorktree, s.browserTabsByWorktree, [
            workspace.worktreeId
          ])
        }
        if (
          workspace.activePageId === pageId &&
          updates.title !== undefined &&
          unifiedIndex !== -1 &&
          (unifiedLabelNeedsRepair || unifiedTabs[unifiedIndex]?.label !== nextWorkspace.title)
        ) {
          nextState.unifiedTabsByWorktree = replaceTabBuckets(s.unifiedTabsByWorktree, [
            [
              workspace.worktreeId,
              unifiedTabs.map((entry, index) =>
                index === unifiedIndex ? { ...entry, label: nextWorkspace.title } : entry
              )
            ]
          ])
        }
        return nextState
      })
      if (updates.loadError === null) {
        get().setBrowserPageCertificateFailure(pageId, null)
      }
    },

    setBrowserPageCertificateFailure: (pageId, failure) => {
      set((s) => {
        const current = s.browserCertificateFailuresByPageId[pageId]
        if (failure === null) {
          if (!current) {
            return s
          }
          const nextFailures = { ...s.browserCertificateFailuresByPageId }
          delete nextFailures[pageId]
          return { browserCertificateFailuresByPageId: nextFailures }
        }
        if (
          !findPage(s.browserPagesByWorkspace, pageId) ||
          browserCertificateFailureEqual(current, failure)
        ) {
          return s
        }
        return {
          browserCertificateFailuresByPageId: {
            ...s.browserCertificateFailuresByPageId,
            [pageId]: failure
          }
        }
      })
    },

    setBrowserTabUrl: (pageId, url) => get().setBrowserPageUrl(pageId, url),

    setBrowserPageUrl: (pageId, url, options) => {
      discardKagiPrivateInitialNavigation(pageId)
      const nextUrl = normalizeUrl(url)
      if (nextUrl !== 'about:blank' && nextUrl !== ORCA_BROWSER_BLANK_URL) {
        const currentPage = findPage(get().browserPagesByWorkspace, pageId)
        if (currentPage) {
          get().recordFeatureInteraction?.('browser')
        }
      }
      set((s) => {
        const page = findPage(s.browserPagesByWorkspace, pageId)
        if (!page) {
          return s
        }
        const workspace = findWorkspace(s.browserTabsByWorktree, page.workspaceId)
        if (!workspace) {
          return s
        }
        // Keep document URL blank at navigation sink too; committing grants here leaks to persistence, publication and address bar.
        const nextPageUrl = page.docLocation ? ORCA_BROWSER_BLANK_URL : nextUrl
        revokeBrowserPageLoadingOwner(page)
        const nextPages = (s.browserPagesByWorkspace[workspace.id] ?? []).map((entry) =>
          entry.id === pageId
            ? {
                ...entry,
                url: nextPageUrl,
                title: normalizeBrowserTitle(entry.title, nextPageUrl, entry.docLocation),
                // Document guests are inert; loading=true would never clear.
                loading: !entry.docLocation,
                loadError: options?.preserveLoadError ? entry.loadError : null
              }
            : entry
        )
        const nextWorkspace = mirrorWorkspaceFromActivePage(workspace, nextPages)
        const nextState = {
          browserPagesByWorkspace: {
            ...s.browserPagesByWorkspace,
            [workspace.id]: nextPages
          },
          browserTabsByWorktree: {
            ...s.browserTabsByWorktree,
            [workspace.worktreeId]: (s.browserTabsByWorktree[workspace.worktreeId] ?? []).map(
              (tab) => (tab.id === workspace.id ? nextWorkspace : tab)
            )
          }
        }
        linkRecordWrite(nextState.browserTabsByWorktree, s.browserTabsByWorktree, [
          workspace.worktreeId
        ])
        return nextState
      })
      if (!options?.preserveLoadError) {
        get().setBrowserPageCertificateFailure(pageId, null)
      }
    }
  }
}
