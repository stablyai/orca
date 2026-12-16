import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { browserInitializationReceiptStale } from '../tab-projection/browser-initialization-presentation'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { markWebSessionBrowserPlacementAdopted } from '../../browser/placement/web-session-browser-placement'
import { findBrowserWorkspaceForRemotePage } from '../tab-projection/mirrored-browser-tabs'
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import { writableWebSessionTabsRecord } from '../snapshots/state-equality-core'
import { isReadyBrowserTab } from '../tab-projection/terminal-surfaces'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { reclaimBrowserClientHostForAdoptedPage } from '../../browser/client-hosting/restored-client-hosted-browser-host-attach'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '../../../../../shared/browser/client-hosting/runtime-browser-placement'

/** Frames own client-hosted tabs; session.tabs gives their pages the placement: a staged handle's landing, a handle for a page the frame drew without one (L282), and each placement the server gives the page after that. */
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
  let handles = state.remoteBrowserPageHandlesByPageId
  for (const tab of snapshot.tabs) {
    if (!isReadyBrowserTab(tab) || tab.placement?.kind !== 'client') {
      continue
    }
    // A frame names its page by the server's id, so a page it drew has no handle to match by.
    const pageId =
      findBrowserWorkspaceForRemotePage(state, worktreeId, environmentId, tab.browserPageId)?.page
        .id ?? framePageId(state, worktreeId, tab.browserPageId)
    const handle = pageId ? handles[pageId] : undefined
    if (
      !pageId ||
      (handle && !takesPublishedPlacement(handle, environmentId, tab.browserPageId, tab.placement))
    ) {
      continue
    }
    if (handles === state.remoteBrowserPageHandlesByPageId) {
      handles = writableWebSessionTabsRecord(
        state,
        'remoteBrowserPageHandlesByPageId',
        batchContext
      )
    }
    if (!handle && tab.placement.browserHostClientId === readBrowserClientHostId()) {
      reclaimBrowserClientHostForAdoptedPage(environmentId)
    }
    annotateBrowserPageHandles(handles, [pageId])
    handles[pageId] = {
      ...handle,
      staged: undefined,
      environmentId,
      remotePageId: tab.browserPageId,
      placement: tab.placement
    }
    markWebSessionBrowserPlacementAdopted({
      environmentId,
      worktreeId,
      remotePageId: tab.browserPageId
    })
  }
  return handles === state.remoteBrowserPageHandlesByPageId
    ? {}
    : { remoteBrowserPageHandlesByPageId: handles }
}

/** A returning host's lease is a new generation, so the server places its pages again; a pane holding the old placement can never attach (#70299). */
function takesPublishedPlacement(
  handle: RemoteBrowserPageHandle,
  environmentId: string,
  remotePageId: string,
  placement: RuntimeBrowserClientPlacement
): boolean {
  return (
    handle.staged === true ||
    (handle.placement?.kind === 'client' &&
      // Generation 0 is a restarted server's held page: placed nowhere yet, so the old placement stays.
      placement.pageHostGeneration !== 0 &&
      handle.environmentId === environmentId &&
      handle.remotePageId === remotePageId &&
      !sameRuntimeBrowserPlacement(handle.placement, placement))
  )
}

function framePageId(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  pageId: string
): string | null {
  return (state.browserTabsByWorktree[worktreeId] ?? []).some((workspace) =>
    (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => page.id === pageId)
  )
    ? pageId
    : null
}
