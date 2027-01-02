import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { forwardConversionAfterNavigation } from '@/store/slices/browser/pages/browser-page-conversion'
import {
  browserInitializationPresentation,
  browserInitializationReceiptCurrent,
  type BrowserInitializationPresentation
} from './browser-initialization-presentation'
import { hasBrowserPageInitializationAction } from '@/lib/browser/navigation/browser-page-deferred-navigation'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type {
  WebSessionTabsSyncState,
  MirroredBrowserTab,
  WebSessionTabsSnapshotApplyOptions
} from '../state'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { peekWebSessionBrowserPlacementGroup } from '../../browser/placement/web-session-browser-placement'
import {
  browserPageEqual,
  optionalRuntimeBrowserPlacementsEqual
} from '../snapshots/state-equality-tabs'
import { sameStringArray } from '../snapshots/state-equality-core'
import { collectLayoutGroupIds } from '../placement/tab-group-layout-tree'
import { buildBrowserUnifiedTab } from './tab-builders'
import { isReadyBrowserTab } from './terminal-surfaces'
import { createAnotherHostBrowserTabMatcher } from '../identity/mirror-row-ownership'

export function findBrowserWorkspaceForRemotePage(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  environmentId: string,
  remotePageId: string,
  preferredWorkspaceId?: string
): { workspace: BrowserWorkspace; page: BrowserPage; unifiedTab: Tab | null } | null {
  let match: { workspace: BrowserWorkspace; page: BrowserPage } | null = null
  for (const workspace of state.browserTabsByWorktree[worktreeId] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      // A relaunch restores streamed pages without a handle; their saved server page id still names this row.
      const identity = handle ?? {
        environmentId: page.browserRuntimeEnvironmentId,
        remotePageId: page.remoteBrowserPageId
      }
      if (identity.environmentId === environmentId && identity.remotePageId === remotePageId) {
        if (preferredWorkspaceId !== undefined && workspace.id === preferredWorkspaceId) {
          match = { workspace, page }
          break
        }
        match ??= { workspace, page }
      }
    }
    if (
      match &&
      preferredWorkspaceId !== undefined &&
      match.workspace.id === preferredWorkspaceId
    ) {
      break
    }
  }
  return match
    ? {
        ...match,
        unifiedTab:
          (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
            (tab) => tab.contentType === 'browser' && tab.entityId === match.workspace.id
          ) ?? null
      }
    : null
}

export function browserWorkspaceHasRemoteEnvironmentPage(
  state: WebSessionTabsSyncState,
  workspace: BrowserWorkspace,
  environmentId: string
): boolean {
  return (state.browserPagesByWorkspace[workspace.id] ?? []).some(
    (page) => state.remoteBrowserPageHandlesByPageId[page.id]?.environmentId === environmentId
  )
}

/** A page of this environment whose guest runs on this desktop, so it survives the host process. */
export function browserWorkspaceHasClientHostedEnvironmentPage(
  state: WebSessionTabsSyncState,
  workspace: BrowserWorkspace,
  environmentId: string
): boolean {
  return (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => {
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    return (
      handle?.environmentId === environmentId &&
      (handle.placement?.kind === 'client' ||
        handle.stagedClientHosted === true ||
        handle.restoredClientHosted === true)
    )
  })
}

/** Retain local title against host URL/Browser fallbacks only while URL matches. Covers staged, server-driven and other-client mirrors; our own guest rows bypass this via resolveMirroredBrowserPageContent. */
function resolveMirroredBrowserTitle(
  tab: RuntimeMobileSessionBrowserTab,
  existingPage: BrowserPage | undefined
): string {
  const published = tab.title.trim()
  const publishedIsHostFallback =
    published === '' || published === tab.url.trim() || published === 'Browser'
  if (existingPage && publishedIsHostFallback && tab.url === existingPage.url) {
    return existingPage.title
  }
  return published || 'Browser'
}

/** Only exact placement lease-holder identity proves this client hosts the guest; client kind alone includes other desktops/web. Ownership starts before attachment to prevent first-snapshot title flicker. */
function clientHostsMirroredBrowserPage(tab: RuntimeMobileSessionBrowserTab): boolean {
  if (tab.placement?.kind !== 'client') {
    return false
  }
  const hostClientId = readBrowserClientHostId()
  return hostClientId !== null && tab.placement.browserHostClientId === hostClientId
}

/** Our guest row owns content; host metadata is delayed echo/create defaults. Rewinding URL also defeats staged-title matching next frame. Other clients have no guest evidence and must follow host content rather than freeze their first snapshot. */
function resolveMirroredBrowserPageContent(
  tab: RuntimeMobileSessionBrowserTab,
  existingPage: BrowserPage | undefined,
  presentation?: BrowserInitializationPresentation,
  previousPresentation?: BrowserInitializationPresentation,
  stale = false,
  reconcile = false
): {
  content: Pick<
    BrowserPage,
    'url' | 'title' | 'loading' | 'canGoBack' | 'canGoForward' | 'faviconUrl'
  >
  preservesLoading: boolean
} {
  const localAction = existingPage && hasBrowserPageInitializationAction(existingPage.id)
  if (
    existingPage &&
    (localAction ||
      stale ||
      (!reconcile && clientHostsMirroredBrowserPage(tab) && !presentation && !previousPresentation))
  ) {
    return {
      preservesLoading: !presentation,
      content: {
        url: existingPage.url,
        title: existingPage.title,
        loading:
          presentation?.disposition === 'pending'
            ? true
            : presentation
              ? false
              : existingPage.loading,
        canGoBack: existingPage.canGoBack,
        canGoForward: existingPage.canGoForward,
        faviconUrl: existingPage.faviconUrl
      }
    }
  }
  return {
    preservesLoading: false,
    content: {
      url: tab.url,
      title: resolveMirroredBrowserTitle(tab, existingPage),
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      // Old hosts omit the field; keep what this client already has.
      faviconUrl: tab.faviconUrl === undefined ? (existingPage?.faviconUrl ?? null) : tab.faviconUrl
    }
  }
}

export function buildMirroredBrowserTabs(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  state: WebSessionTabsSyncState,
  hostGroupIdByTabId: ReadonlyMap<string, string>,
  fallbackGroupId: string,
  sortOffset: number,
  now: number,
  reconciliation?: WebSessionTabsSnapshotApplyOptions['reconcileBrowserPage']
): MirroredBrowserTab[] {
  const renderedGroupIds = collectLayoutGroupIds(state.layoutByWorktree[snapshot.worktree])
  const clientGroupIds = new Set(
    (state.groupsByWorktree[snapshot.worktree] ?? []).map((group) => group.id)
  )
  let namesTabOfAnotherHost: ReturnType<typeof createAnotherHostBrowserTabMatcher> | undefined
  return snapshot.tabs.filter(isReadyBrowserTab).flatMap((tab, index) => {
    const existing = findBrowserWorkspaceForRemotePage(
      state,
      snapshot.worktree,
      environmentId,
      tab.browserPageId,
      tab.browserWorkspaceId
    )
    if (!existing) {
      namesTabOfAnotherHost ??= createAnotherHostBrowserTabMatcher(
        state,
        snapshot.worktree,
        environmentId
      )
      if (namesTabOfAnotherHost(tab)) {
        return []
      }
    }
    const workspaceId = existing?.workspace.id ?? tab.browserWorkspaceId
    const pageId = existing?.page.id ?? tab.browserPageId
    const createdAt = existing?.page.createdAt ?? now + sortOffset + index
    const recordedClientGroupId = peekWebSessionBrowserPlacementGroup({
      environmentId,
      worktreeId: snapshot.worktree,
      remotePageId: tab.browserPageId
    })
    const hostGroupId = hostGroupIdByTabId.get(tab.id) ?? fallbackGroupId
    const existingClientGroupId =
      existing?.unifiedTab?.groupId !== hostGroupId ? existing?.unifiedTab?.groupId : undefined
    // Staged rows’ current groups reflect user moves and beat create intent; unstaged early mirrors still need the record to repair host placement.
    const preferredClientGroupId =
      existing && state.remoteBrowserPageHandlesByPageId[existing.page.id]?.staged === true
        ? (existing.unifiedTab?.groupId ?? recordedClientGroupId)
        : (recordedClientGroupId ?? existingClientGroupId)
    const clientGroupId =
      preferredClientGroupId &&
      clientGroupIds.has(preferredClientGroupId) &&
      (renderedGroupIds.size === 0 || renderedGroupIds.has(preferredClientGroupId))
        ? preferredClientGroupId
        : undefined
    const groupId = clientGroupId ?? hostGroupId
    const previousHandle = existing ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
    const presentation = browserInitializationPresentation(snapshot, tab, previousHandle)
    const { content, preservesLoading } = resolveMirroredBrowserPageContent(
      tab,
      existing?.page,
      presentation,
      previousHandle?.initializationPresentation,
      !browserInitializationReceiptCurrent(snapshot) &&
        Boolean(previousHandle?.initializationPresentation),
      reconciliation?.page === existing?.page &&
        previousHandle?.environmentId === reconciliation?.handle.environmentId &&
        previousHandle?.remotePageId === reconciliation?.handle.remotePageId &&
        optionalRuntimeBrowserPlacementsEqual(
          previousHandle?.placement,
          reconciliation?.handle.placement
        )
    )
    const nextPage: BrowserPage = redactBrowserMetadata({
      id: pageId,
      workspaceId,
      worktreeId: snapshot.worktree,
      ...content,
      convertedTo: forwardConversionAfterNavigation(existing?.page, content),
      // Guest owns client-hosted loadError; host omission must not clear it.
      loadError:
        (tab.placement?.kind === 'client'
          ? presentation &&
            (previousHandle?.initializationPresentation ||
              !optionalRuntimeBrowserPlacementsEqual(previousHandle?.placement, tab.placement) ||
              tab.placement.pageHostGeneration === 0)
            ? null
            : existing?.page.loadError
          : tab.loadError) ?? null,
      createdAt,
      browserRuntimeEnvironmentId: environmentId,
      viewportPresetId: existing?.page.viewportPresetId ?? null
    })
    // Reuse requires workspaceId equality or removed-workspace cleanup misses the retained page list.
    const page = existing && browserPageEqual(existing.page, nextPage) ? existing.page : nextPage
    const existingPageIds = existing?.workspace.pageIds
    const workspace: BrowserWorkspace = {
      id: workspaceId,
      worktreeId: snapshot.worktree,
      label: existing?.workspace.label,
      sessionProfileId: existing?.workspace.sessionProfileId ?? null,
      activePageId: page.id,
      // Why: the tab strip skips a tab only while every field keeps its identity.
      pageIds:
        existingPageIds && sameStringArray(existingPageIds, [page.id])
          ? existingPageIds
          : [page.id],
      url: page.url,
      title: page.title,
      loading: page.loading,
      faviconUrl: page.faviconUrl,
      canGoBack: page.canGoBack,
      canGoForward: page.canGoForward,
      loadError: page.loadError,
      createdAt
    }
    return {
      workspace,
      page,
      previousPage: existing?.page,
      preservesLoading,
      certificateFailure: tab.certificateFailure ?? null,
      audible: tab.audible === true,
      audioMuted: tab.audioMuted === true,
      sourceTab: tab,
      remotePageId: tab.browserPageId,
      initializationPresentation: presentation,
      ...(tab.browserProfileId ? { browserProfileId: tab.browserProfileId } : {}),
      ...(tab.placement ? { placement: tab.placement } : {}),
      unifiedTab: buildBrowserUnifiedTab(
        workspace,
        tab,
        existing?.unifiedTab ?? null,
        groupId,
        environmentId
      ),
      hostTabId: tab.id,
      ...(clientGroupId ? { clientGroupId } : {})
    }
  })
}
