import {
  queueKagiPrivateInitialNavigation,
  discardKagiPrivateInitialNavigation
} from '@/lib/kagi-private-initial-navigation'
import { copyBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import type {
  BrowserSlice,
  BrowserSliceGet,
  BrowserSliceSet,
  RemoteBrowserPageHandle
} from '../browser-slice-contract'
import {
  assertBrowserPageIdUnused,
  buildBrowserPage,
  findPage,
  findWorkspace,
  mirrorWorkspaceFromActivePage
} from './browser-page-records'
import '../../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import { closeRemoteBrowserPageInOwningEnvironment } from '../hosts/browser-remote-close'
import { releaseDocPreviewGrant } from '@/lib/browser/documents/doc-preview-grants'
import { admitBrowserPageMount } from '@/components/browser-pane/host-guest/retention/browser-page-mount-admission'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { sendBrowserLayoutCommand } from '../tabs/browser-layout-owner-commands'
import { forgetBrowserAgentPage } from '@/components/browser-pane/agent-cursor/browser-agent-activity-state'

export function createBrowserPageCreateActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'createBrowserPage' | 'closeBrowserPage'> {
  return {
    createBrowserPage: (workspaceId, url, options) => {
      const workspace = findWorkspace(get().browserTabsByWorktree, workspaceId)
      if (!workspace) {
        return null
      }
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        assertBrowserPageIdUnused(get(), options?.browserPageId)
      }
      const page = buildBrowserPage(
        workspaceId,
        workspace.worktreeId,
        url,
        options?.title,
        options?.browserRuntimeEnvironmentId,
        ORCA_LAYOUT_OWNER_IS_MAIN ? options?.browserPageId : undefined,
        options?.docLocation
      )
      if (!options?.browserRuntimeEnvironmentId && !options?.docLocation) {
        queueKagiPrivateInitialNavigation(page.id, url)
      }
      if (!options?.browserRuntimeEnvironmentId && !options?.docLocation) {
        admitBrowserPageMount(page.id)
      }
      const addPage = (): void => {
        // The tab may have closed while main was asked.
        const current = findWorkspace(get().browserTabsByWorktree, workspaceId)
        if (!current) {
          return
        }
        set((s) => {
          const pages = s.browserPagesByWorkspace[workspaceId] ?? []
          const shouldActivate = options?.activate ?? true
          const nextPages = [...pages, page]
          const nextWorkspace = mirrorWorkspaceFromActivePage(
            {
              ...current,
              activePageId: shouldActivate ? page.id : (current.activePageId ?? page.id),
              pageIds: nextPages.map((entry) => entry.id)
            },
            nextPages
          )
          const shouldUpdateGlobalActiveSurface =
            shouldActivate &&
            s.activeWorktreeId === current.worktreeId &&
            s.activeBrowserTabIdByWorktree[current.worktreeId] === workspaceId
          const shouldFocusAddressBar =
            shouldUpdateGlobalActiveSurface &&
            !page.docLocation &&
            (page.url === 'about:blank' || page.url === ORCA_BROWSER_BLANK_URL)

          return {
            browserPagesByWorkspace: {
              ...s.browserPagesByWorkspace,
              [workspaceId]: nextPages
            },
            browserTabsByWorktree: {
              ...s.browserTabsByWorktree,
              [current.worktreeId]: (s.browserTabsByWorktree[current.worktreeId] ?? []).map((tab) =>
                tab.id === workspaceId ? nextWorkspace : tab
              )
            },
            pendingAddressBarFocusByPageId: shouldFocusAddressBar
              ? {
                  ...s.pendingAddressBarFocusByPageId,
                  [page.id]: true
                }
              : s.pendingAddressBarFocusByPageId,
            pendingAddressBarFocusByTabId: shouldFocusAddressBar
              ? {
                  ...s.pendingAddressBarFocusByTabId,
                  [page.id]: true
                }
              : s.pendingAddressBarFocusByTabId
          }
        })

        const nextWorkspace = findWorkspace(get().browserTabsByWorktree, workspaceId)
        if (nextWorkspace?.activePageId === page.id) {
          const item = Object.values(get().unifiedTabsByWorktree)
            .flat()
            .find((entry) => entry.contentType === 'browser' && entry.entityId === workspaceId)
          if (item) {
            get().setTabLabel(item.id, page.title)
          }
        }
      }
      // Switch point: main adds the page to the tab first; the window shows it once main did.
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        sendBrowserLayoutCommand(
          get,
          workspace.worktreeId,
          { type: 'openBrowserPage', browserTabId: workspaceId, pageId: page.id },
          { here: addPage, shown: addPage }
        )
      ) {
        return page
      }
      addPage()
      return page
    },

    closeBrowserPage: (pageId) => {
      discardKagiPrivateInitialNavigation(pageId)
      forgetBrowserAgentPage(pageId)
      const closeHere = (): void => {
        let closedWorkspaceIdForLabel: string | null = null
        let docPageIdToRelease: string | null = null
        const remotePagesToClose: { worktreeId: string; handle: RemoteBrowserPageHandle }[] = []
        set((s) => {
          const page = findPage(s.browserPagesByWorkspace, pageId)
          if (!page) {
            return s
          }
          const workspace = findWorkspace(s.browserTabsByWorktree, page.workspaceId)
          if (!workspace) {
            return s
          }
          closedWorkspaceIdForLabel = page.workspaceId
          docPageIdToRelease = page.docLocation ? page.id : null
          const currentPages = s.browserPagesByWorkspace[workspace.id] ?? []
          const nextPages = currentPages.filter((entry) => entry.id !== pageId)
          const closedIdx = currentPages.findIndex((entry) => entry.id === pageId)
          const nextActivePageId =
            workspace.activePageId === pageId
              ? ((nextPages[closedIdx] ?? nextPages[closedIdx - 1] ?? null)?.id ?? null)
              : workspace.activePageId
          const nextWorkspace = mirrorWorkspaceFromActivePage(
            {
              ...workspace,
              activePageId: nextActivePageId,
              pageIds: nextPages.map((entry) => entry.id)
            },
            nextPages
          )
          const remoteHandle = s.remoteBrowserPageHandlesByPageId[pageId]
          if (remoteHandle) {
            remotePagesToClose.push({ worktreeId: page.worktreeId, handle: remoteHandle })
          }
          const nextRemoteBrowserPageHandlesByPageId = copyBrowserPageHandles(
            s.remoteBrowserPageHandlesByPageId,
            [pageId]
          )
          delete nextRemoteBrowserPageHandlesByPageId[pageId]
          const nextBrowserAnnotationsByPageId = { ...s.browserAnnotationsByPageId }
          const nextBrowserAnnotationMarkerIdsByPageId = { ...s.browserAnnotationMarkerIdsByPageId }
          delete nextBrowserAnnotationsByPageId[pageId]
          delete nextBrowserAnnotationMarkerIdsByPageId[pageId]
          const nextBrowserCertificateFailuresByPageId = {
            ...s.browserCertificateFailuresByPageId
          }
          delete nextBrowserCertificateFailuresByPageId[pageId]
          const nextBrowserAudiblePageIds =
            pageId in s.browserAudiblePageIds
              ? { ...s.browserAudiblePageIds }
              : s.browserAudiblePageIds
          if (nextBrowserAudiblePageIds !== s.browserAudiblePageIds) {
            delete nextBrowserAudiblePageIds[pageId]
          }

          return {
            browserPagesByWorkspace: {
              ...s.browserPagesByWorkspace,
              [workspace.id]: nextPages
            },
            browserTabsByWorktree: {
              ...s.browserTabsByWorktree,
              [workspace.worktreeId]: (s.browserTabsByWorktree[workspace.worktreeId] ?? []).map(
                (tab) => (tab.id === workspace.id ? nextWorkspace : tab)
              )
            },
            recentlyClosedBrowserPagesByWorkspace: {
              ...s.recentlyClosedBrowserPagesByWorkspace,
              [workspace.id]: [
                page,
                ...(s.recentlyClosedBrowserPagesByWorkspace[workspace.id] ?? []).filter(
                  (entry) => entry.id !== page.id
                )
              ].slice(0, 10)
            },
            pendingAddressBarFocusByPageId: Object.fromEntries(
              Object.entries(s.pendingAddressBarFocusByPageId).filter(
                ([pendingPageId]) => pendingPageId !== pageId
              )
            ),
            pendingAddressBarFocusByTabId: Object.fromEntries(
              Object.entries(s.pendingAddressBarFocusByTabId).filter(
                ([pendingPageId]) => pendingPageId !== pageId
              )
            ),
            remoteBrowserPageHandlesByPageId: nextRemoteBrowserPageHandlesByPageId,
            browserCertificateFailuresByPageId: nextBrowserCertificateFailuresByPageId,
            browserAudiblePageIds: nextBrowserAudiblePageIds,
            browserAnnotationsByPageId: nextBrowserAnnotationsByPageId,
            browserAnnotationMarkerIdsByPageId: nextBrowserAnnotationMarkerIdsByPageId
          }
        })

        for (const remotePage of remotePagesToClose) {
          closeRemoteBrowserPageInOwningEnvironment(
            remotePage.worktreeId,
            remotePage.handle,
            get().recordClientHostedBrowserCloseIntents
          )
        }

        if (docPageIdToRelease) {
          releaseDocPreviewGrant(docPageIdToRelease)
        }

        const closedWorkspaceId = closedWorkspaceIdForLabel
        if (!closedWorkspaceId) {
          return
        }
        const workspace = findWorkspace(get().browserTabsByWorktree, closedWorkspaceId)
        const item = Object.values(get().unifiedTabsByWorktree)
          .flat()
          .find((entry) => entry.contentType === 'browser' && entry.entityId === closedWorkspaceId)
        if (item && workspace) {
          get().setTabLabel(item.id, workspace.title)
        }
      }
      const page = ORCA_LAYOUT_OWNER_IS_MAIN
        ? findPage(get().browserPagesByWorkspace, pageId)
        : null
      const owner = page ? findWorkspace(get().browserTabsByWorktree, page.workspaceId) : null
      // Switch point: main drops the page from its tab first; the window closes it once main did.
      if (
        page &&
        owner &&
        sendBrowserLayoutCommand(
          get,
          owner.worktreeId,
          { type: 'closeBrowserPage', browserTabId: owner.id, pageId },
          { here: closeHere, shown: closeHere }
        )
      ) {
        return
      }
      closeHere()
    }
  }
}
