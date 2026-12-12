import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { editorRowHost } from '../../../../shared/workspace-session/session-tab-file-host'
import { remoteTabFaviconUrl } from '../../../../shared/browser/browser-favicon-url'
import { getBrowserPageRuntimeEnvironmentId } from '../../../../shared/browser/browser-page-runtime-owner'
import type { MobileSessionWorktreeInputs } from './types'
import { isUnifiedTabActiveInActiveGroup } from './mobile-session-surfaces'

export function buildMobileBrowserTab(
  inputs: MobileSessionWorktreeInputs,
  workspace: NonNullable<AppState['browserTabsByWorktree'][string]>[number],
  unifiedTab?: Tab
): RuntimeMobileSessionBrowserTab {
  const pages = inputs.pagesByBrowserWorkspaceId.get(workspace.id) ?? []
  const activePage = pages.find((page) => page.id === workspace.activePageId) ?? pages[0] ?? null
  const title =
    activePage?.title || workspace.title || activePage?.url || workspace.url || 'Browser'
  const unifiedTabId = unifiedTab?.id
  const pageRuntime = activePage
    ? getBrowserPageRuntimeEnvironmentId(activePage, inputs.browserRuntimeEnvironmentId)
    : null
  const remoteHandle = activePage
    ? inputs.remoteBrowserPageHandlesByPageId.get(activePage.id)
    : undefined
  const browserPageId = activePage
    ? pageRuntime === inputs.browserRuntimeEnvironmentId
      ? pageRuntime === null
        ? activePage.id
        : remoteHandle &&
            remoteHandle.environmentId === pageRuntime &&
            !remoteHandle.staged &&
            !remoteHandle.stagedClientHosted &&
            !remoteHandle.restoredFromSession
          ? remoteHandle.remotePageId
          : null
      : null
    : null
  return redactBrowserMetadata({
    type: 'browser',
    id: unifiedTabId ?? workspace.id,
    title,
    browserWorkspaceId: workspace.id,
    ...(unifiedTabId
      ? { tabReference: { unifiedTabId, kind: 'browser' as const, browserPageId } }
      : {}),
    browserPageId: activePage?.id ?? workspace.activePageId ?? null,
    browserProfileId:
      workspace.sessionProfileId === undefined || activePage?.browserRuntimeEnvironmentId
        ? undefined
        : (workspace.sessionProfileId ?? 'default'),
    url: activePage?.url ?? workspace.url ?? 'about:blank',
    loading: activePage?.loading ?? workspace.loading,
    canGoBack: activePage?.canGoBack ?? workspace.canGoBack,
    canGoForward: activePage?.canGoForward ?? workspace.canGoForward,
    faviconUrl: remoteTabFaviconUrl(activePage?.faviconUrl),
    // Null means the active page cleared its failure; do not resurrect a stale workspace error.
    loadError: activePage ? activePage.loadError : workspace.loadError,
    certificateFailure: activePage
      ? (inputs.certificateFailureByBrowserPageId.get(activePage.id) ?? null)
      : null,
    // Like the local tab strip: any of the tab's pages playing makes the tab audible.
    ...(pages.some((page) => inputs.audibleBrowserPageIds.has(page.id))
      ? { audible: true as const }
      : {}),
    ...(inputs.audioMutedBrowserWorkspaceIds.has(workspace.id)
      ? { audioMuted: true as const }
      : {}),
    color: unifiedTab?.color ?? null,
    isPinned: unifiedTab?.isPinned === true,
    isActive: unifiedTabId
      ? isUnifiedTabActiveInActiveGroup(inputs, unifiedTabId)
      : inputs.activeBrowserWorkspaceId === workspace.id,
    // A page on a paired server is that server's; served back to it, it takes over its own tab (#36386).
    ...editorRowHost({ runtimeEnvironmentId: activePage?.browserRuntimeEnvironmentId })
  })
}
