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
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import { writableWebSessionTabsRecord } from '../snapshots/state-equality-core'
import { resolveClientHostedPageOwnership } from '../snapshots/apply-browser-records'
import { isReadyBrowserTab } from '../tab-projection/terminal-surfaces'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { reclaimBrowserClientHostForAdoptedPage } from '../../browser/client-hosting/restored-client-hosted-browser-host-attach'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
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
  let pageIndex: ReturnType<typeof indexFrameWorktreePages> | undefined
  let handlesMutated = false
  for (const tab of snapshot.tabs) {
    const placement = isReadyBrowserTab(tab) ? tab.placement : undefined
    if (!isReadyBrowserTab(tab) || (placement?.kind !== 'client' && !tab.browserProfileId)) {
      continue
    }
    // A frame names its page by the server's id, so a page it drew has no handle to match by.
    const idx = (pageIndex ??= indexFrameWorktreePages(state, worktreeId, environmentId))
    const matched = idx.byR.get(tab.browserPageId) ?? idx.byP.get(tab.browserPageId)
    if (!matched) {
      continue
    }
    const { workspace, page } = matched
    const pageId = page.id
    const handle = handlesMutated ? handles[pageId] : matched.handle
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
      ownHostId,
      relayedWsl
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
    handles[pageId] = ((handlesMutated = true), next.handle)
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
  ownHostId,
  relayedWsl
}: {
  snapshot: RuntimeMobileSessionTabsResult
  tab: RuntimeMobileSessionBrowserTab
  remotePageId: string
  placement: RuntimeBrowserClientPlacement
  workspace: BrowserWorkspace
  handle: RemoteBrowserPageHandle | undefined
  environmentId: string
  ownHostId: string | null
  relayedWsl: boolean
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
  const takesPlacement =
    !handle || takesPublishedPlacement(handle, environmentId, remotePageId, placement)
  const nextPlacement = takesPlacement ? placement : handle?.placement
  const hostId = workspace.clientHost?.browserHostClientId
  const { placedHere, shouldReclaim } = resolveClientHostedPageOwnership(
    handle,
    environmentId,
    remotePageId,
    nextPlacement,
    hostId,
    ownHostId,
    relayedWsl
  )
  const handleChanged =
    takesPlacement ||
    handle.initializationPresentation !== nextPresentation ||
    handle.browserProfileId !== nextProfileId ||
    Boolean(handle.placedHere) !== placedHere
  if (!handleChanged) {
    return null
  }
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

function indexFrameWorktreePages(s: WebSessionTabsSyncState, wt: string, env: string) {
  type H = { workspace: BrowserWorkspace; page: BrowserPage; handle?: RemoteBrowserPageHandle }
  const [byR, byP] = [new Map<string, H>(), new Map<string, H>()]
  for (const workspace of s.browserTabsByWorktree[wt] ?? []) {
    for (const page of s.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = s.remoteBrowserPageHandlesByPageId[page.id]
      const e = handle ? handle.environmentId : page.browserRuntimeEnvironmentId
      const r = handle ? handle.remotePageId : page.remoteBrowserPageId
      const hit: H = { workspace, page, handle }
      void (e === env && r != null && !byR.has(r) && byR.set(r, hit))
      void (!byP.has(page.id) && byP.set(page.id, hit))
    }
  }
  return { byR, byP }
}
