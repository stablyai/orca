import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import {
  browserInitializationPresentation,
  browserInitializationReceiptStale
} from '../tab-projection/browser-initialization-presentation'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { mirrorWorkspaceFromActivePage } from '@/store/slices/browser/pages/browser-page-records'
import { markWebSessionBrowserPlacementAdopted } from '../../browser/placement/web-session-browser-placement'
import { findBrowserWorkspaceForRemotePage } from '../tab-projection/mirrored-browser-tabs'
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import { writableWebSessionTabsRecord } from '../snapshots/state-equality-core'
import { isReadyBrowserTab } from '../tab-projection/terminal-surfaces'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { reclaimBrowserClientHostForAdoptedPage } from '../../browser/client-hosting/restored-client-hosted-browser-host-attach'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
  RESTORED_BROWSER_CLIENT_HOST_ID,
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '#shared/browser/client-hosting/runtime-browser-placement'

/** Frames own browser tabs; session.tabs gives a streamed page's handle its profile, and client-hosted pages the placement: a staged handle's landing, a handle for a page the frame drew without one, and each placement the server gives the page after that. */
export function adoptFrameDrawnClientHostedBrowserHandles(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  batchContext?: WebSessionTabsBatchContext
): Partial<WebSessionTabsSyncState> {
  if (browserInitializationReceiptStale(snapshot)) {
    return {}
  }
  const ownHostId = readBrowserClientHostId()
  const relayedWsl = Boolean(parseRelayedWslHostEnvironmentId(environmentId))
  let handles = state.remoteBrowserPageHandlesByPageId
  let pagesByWorkspace = state.browserPagesByWorkspace
  const hydratedWorkspaceIds = new Set<string>()
  for (const tab of snapshot.tabs) {
    const placement = isReadyBrowserTab(tab) ? tab.placement : undefined
    if (!isReadyBrowserTab(tab) || (placement?.kind !== 'client' && !tab.browserProfileId)) {
      continue
    }
    // A frame names its page by the server's id, so a page it drew has no handle to match by.
    const matched =
      findBrowserWorkspaceForRemotePage(state, worktreeId, environmentId, tab.browserPageId) ??
      frameWorkspaceForPage(state, worktreeId, tab.browserPageId)
    if (!matched) {
      continue
    }
    const { workspace, page } = matched
    const pageId = page.id
    const handle = handles[pageId]
    if (
      handle &&
      !handle.staged &&
      (handle.environmentId !== environmentId || handle.remotePageId !== tab.browserPageId)
    ) {
      continue
    }
    if (placement?.kind !== 'client') {
      // The stream pane writes a streamed page's handle; the row only says which profile it runs in.
      if (handle && !handle.staged && handle.browserProfileId !== tab.browserProfileId) {
        if (handles === state.remoteBrowserPageHandlesByPageId) {
          handles = writableWebSessionTabsRecord(
            state,
            'remoteBrowserPageHandlesByPageId',
            batchContext
          )
        }
        annotateBrowserPageHandles(handles, [pageId])
        handles[pageId] = { ...handle, browserProfileId: tab.browserProfileId }
      }
      continue
    }
    const hydratedPage = hydratePlaceholderClientPage(page, tab)
    if (hydratedPage) {
      if (pagesByWorkspace === state.browserPagesByWorkspace) {
        pagesByWorkspace = writableWebSessionTabsRecord(
          state,
          'browserPagesByWorkspace',
          batchContext
        )
      }
      pagesByWorkspace[workspace.id] = (pagesByWorkspace[workspace.id] ?? []).map((entry) =>
        entry.id === pageId ? hydratedPage : entry
      )
      hydratedWorkspaceIds.add(workspace.id)
    }

    const next = buildUpdatedFrameClientHandle({
      snapshot,
      tab,
      remotePageId: tab.browserPageId,
      placement,
      workspace,
      handle,
      environmentId,
      ownHostId
    })
    if (!next) {
      continue
    }
    if (handles === state.remoteBrowserPageHandlesByPageId) {
      handles = writableWebSessionTabsRecord(
        state,
        'remoteBrowserPageHandlesByPageId',
        batchContext
      )
    }
    if (next.shouldReclaim && !relayedWsl) {
      reclaimBrowserClientHostForAdoptedPage(environmentId)
    }
    annotateBrowserPageHandles(handles, [pageId])
    handles[pageId] = next.handle
    markWebSessionBrowserPlacementAdopted({
      environmentId,
      worktreeId,
      remotePageId: tab.browserPageId
    })
  }
  const patch: Partial<WebSessionTabsSyncState> = {}
  if (handles !== state.remoteBrowserPageHandlesByPageId) {
    patch.remoteBrowserPageHandlesByPageId = handles
  }
  if (pagesByWorkspace !== state.browserPagesByWorkspace) {
    patch.browserPagesByWorkspace = pagesByWorkspace
  }
  if (hydratedWorkspaceIds.size === 0) {
    return patch
  }
  return {
    ...patch,
    browserTabsByWorktree: {
      ...state.browserTabsByWorktree,
      [worktreeId]: (state.browserTabsByWorktree[worktreeId] ?? []).map((entry) =>
        hydratedWorkspaceIds.has(entry.id)
          ? mirrorWorkspaceFromActivePage(entry, pagesByWorkspace[entry.id] ?? [])
          : entry
      )
    }
  }
}

function buildUpdatedFrameClientHandle({
  snapshot,
  tab,
  remotePageId,
  placement,
  workspace,
  handle,
  environmentId,
  ownHostId
}: {
  snapshot: RuntimeMobileSessionTabsResult
  tab: RuntimeMobileSessionBrowserTab
  remotePageId: string
  placement: RuntimeBrowserClientPlacement
  workspace: BrowserWorkspace
  handle: RemoteBrowserPageHandle | undefined
  environmentId: string
  ownHostId: string | null
}): { handle: RemoteBrowserPageHandle; shouldReclaim: boolean } | null {
  if (
    handle &&
    !handle.staged &&
    (handle.environmentId !== environmentId || handle.remotePageId !== remotePageId)
  ) {
    return null
  }
  const nextPresentation = browserInitializationPresentation(snapshot, tab, handle)
  const nextProfileId = tab.browserProfileId ?? handle?.browserProfileId
  const placedHere =
    handle?.placedHere === true ||
    Boolean(
      ownHostId &&
      (placement.browserHostClientId === ownHostId ||
        workspace.clientHost?.browserHostClientId === ownHostId)
    )
  const takesPlacement =
    !handle || takesPublishedPlacement(handle, environmentId, remotePageId, placement)
  const nextPlacement = takesPlacement ? placement : handle?.placement
  const handleChanged =
    takesPlacement ||
    handle.initializationPresentation !== nextPresentation ||
    handle.browserProfileId !== nextProfileId ||
    (placedHere && !handle.placedHere)
  if (!handleChanged) {
    return null
  }
  const firstAdoption = !handle || !handle.placement || handle.restoredFromSession === true
  const shouldReclaim =
    firstAdoption && ownHostId !== null && shouldReclaimOnAdoption(placement, workspace, ownHostId)
  return {
    shouldReclaim,
    handle: {
      environmentId,
      remotePageId,
      ...(placedHere ? { placedHere: true as const } : {}),
      ...(nextProfileId ? { browserProfileId: nextProfileId } : {}),
      ...(nextPresentation ? { initializationPresentation: nextPresentation } : {}),
      ...(nextPlacement ? { placement: nextPlacement } : {})
    }
  }
}

function shouldReclaimOnAdoption(
  placement: RuntimeBrowserClientPlacement,
  workspace: BrowserWorkspace,
  ownHostId: string
): boolean {
  if (placement.browserHostClientId === ownHostId) {
    return true
  }
  return (
    placement.browserHostClientId === RESTORED_BROWSER_CLIENT_HOST_ID &&
    (!workspace.clientHost?.browserHostClientId ||
      workspace.clientHost.browserHostClientId === ownHostId)
  )
}

/** A returning host's lease is a new generation, so the server places its pages again; a pane holding the old placement can never attach (#70299). */
function takesPublishedPlacement(
  handle: RemoteBrowserPageHandle,
  environmentId: string,
  remotePageId: string,
  placement: RuntimeBrowserClientPlacement
): boolean {
  if (handle.staged === true) {
    return true
  }
  if (handle.environmentId !== environmentId || handle.remotePageId !== remotePageId) {
    return false
  }
  if (!handle.placement || handle.restoredFromSession === true) {
    return true
  }
  return (
    handle.placement.kind === 'client' &&
    // Generation 0 is a restarted server's held page: placed nowhere yet, so the old placement stays.
    placement.pageHostGeneration !== 0 &&
    !sameRuntimeBrowserPlacement(handle.placement, placement)
  )
}

function hydratePlaceholderClientPage(
  page: BrowserPage,
  tab: RuntimeMobileSessionBrowserTab
): BrowserPage | null {
  const needsUrl = isBlankBrowserUrl(page.url) && Boolean(tab.url) && !isBlankBrowserUrl(tab.url)
  const publishedTitle = tab.title.trim()
  const needsTitle =
    (!page.title.trim() || page.title === 'Browser' || isBlankBrowserUrl(page.title)) &&
    Boolean(publishedTitle) &&
    publishedTitle !== 'Browser'
  const needsFavicon = !page.faviconUrl && Boolean(tab.faviconUrl)
  if (!needsUrl && !needsTitle && !needsFavicon) {
    return null
  }
  return redactBrowserMetadata({
    ...page,
    ...(needsUrl ? { url: tab.url } : {}),
    ...(needsTitle ? { title: publishedTitle } : {}),
    ...(needsFavicon ? { faviconUrl: tab.faviconUrl ?? null } : {})
  })
}

function frameWorkspaceForPage(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  pageId: string
): { workspace: BrowserWorkspace; page: BrowserPage } | null {
  for (const workspace of state.browserTabsByWorktree[worktreeId] ?? []) {
    const page = (state.browserPagesByWorkspace[workspace.id] ?? []).find(
      (entry) => entry.id === pageId
    )
    if (page) {
      return { workspace, page }
    }
  }
  return null
}
