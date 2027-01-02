import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RemoteBrowserPageHandle } from '../../../store/slices/browser/browser-slice-contract'

export function buildBrowserSessionData(
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>,
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  activeBrowserTabIdByWorktree: Record<string, string | null>,
  remoteBrowserPageHandlesByPageId: Record<string, RemoteBrowserPageHandle>,
  browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]>
): Pick<
  WorkspaceSessionState,
  'browserTabsByWorktree' | 'browserPagesByWorkspace' | 'activeBrowserTabIdByWorktree'
> {
  return {
    // Why: guest webContents are recreated on restore, so persist only lightweight chrome state (loading reset to false).
    browserTabsByWorktree: buildPersistedBrowserTabsByWorktree(browserTabsByWorktree),
    browserPagesByWorkspace: buildPersistedBrowserPagesByWorkspace(
      browserPagesByWorkspace,
      remoteBrowserPageHandlesByPageId,
      browserAnnotationsByPageId
    ),
    activeBrowserTabIdByWorktree
  }
}

export function buildPersistedBrowserTabsByWorktree(
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>
): WorkspaceSessionState['browserTabsByWorktree'] {
  return Object.fromEntries(
    Object.entries(browserTabsByWorktree)
      // Pinned websites are saved in settings; their browsers are not workspace tabs.
      .filter(([worktreeId]) => worktreeId !== PINNED_WEBSITES_OWNER_ID)
      .map(([worktreeId, tabs]) => [
        worktreeId,
        tabs.map((tab) => ({ ...redactBrowserMetadata(tab), loading: false }))
      ])
  )
}

export function buildPersistedBrowserPagesByWorkspace(
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  remoteBrowserPageHandlesByPageId: Record<string, RemoteBrowserPageHandle>,
  browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]>
): WorkspaceSessionState['browserPagesByWorkspace'] {
  return Object.fromEntries(
    Object.entries(browserPagesByWorkspace)
      .filter(([, pages]) => pages[0]?.worktreeId !== PINNED_WEBSITES_OWNER_ID)
      .map(([workspaceId, pages]) => [
        workspaceId,
        pages.map(({ remoteBrowserPagePlacedHere: _stalePlacedHere, ...page }) => {
          // Placed-here is recomputed from the live handle; a stale saved flag must not outlive it.
          void _stalePlacedHere
          const annotations = browserAnnotationsByPageId[page.id]
          return {
            ...redactBrowserMetadata(page),
            loading: false,
            ...persistedRemoteBrowserPageIdentity(remoteBrowserPageHandlesByPageId[page.id]),
            ...(annotations?.length ? { annotations } : {})
          }
        })
      ])
  )
}

// Persist host page identity/client-hosted status before republished placement arrives; restored markers must survive a second quit too.
function persistedRemoteBrowserPageIdentity(
  handle: RemoteBrowserPageHandle | undefined
): Pick<
  BrowserPage,
  'remoteBrowserPageId' | 'remoteBrowserPageClientHosted' | 'remoteBrowserPagePlacedHere'
> {
  if (!handle) {
    return {}
  }
  const clientHosted = handle.placement?.kind === 'client' || handle.restoredClientHosted === true
  const placedHere = handle.placedHere === true
  return {
    remoteBrowserPageId: handle.remotePageId,
    ...(clientHosted ? { remoteBrowserPageClientHosted: true } : {}),
    ...(clientHosted && placedHere ? { remoteBrowserPagePlacedHere: true } : {})
  }
}
