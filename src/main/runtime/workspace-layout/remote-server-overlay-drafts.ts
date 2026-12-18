import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  PureClientDesktopOverlay,
  PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedBrowserPage } from '../../../shared/workspace-session/workspace-session-state-types'
import type { createWindowShareFrames } from '../terminal/surface/window-layout-share-frames'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'
import type { RemoteServerLayoutManager } from './remote-server-layout-client'
import type {
  RemoteLayoutStructuralDelta,
  RemoteServerLayoutTransport
} from './remote-server-layout-types'

export type RemoteServerUpstreamSessionDeps = {
  readonly getTransport: () => RemoteServerLayoutTransport | null
  readonly isActive: () => boolean
  readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare
  readonly logFailure: (what: string, error: unknown) => void
  readonly readOverlay?: () => PureClientDesktopOverlay | null
  readonly onRefused: (code: string) => void
  readonly onCommitted: (delta: RemoteLayoutStructuralDelta) => void
}

/** Attach desktop-only browser pages from the overlay onto fanned-out paired layouts. */
export function createRemoteOverlayDrafts(readOverlay?: () => PureClientDesktopOverlay | null) {
  return {
    attach: (_key: string, layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout => {
      if (!readOverlay || layout.browserTabs.length === 0) {
        return layout
      }
      let overlay: PureClientDesktopOverlay | null | undefined
      let browserPagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
      for (const tab of layout.browserTabs) {
        if (!tab.clientHost?.desktopOnly || layout.browserPagesByWorkspace?.[tab.id]?.length) {
          continue
        }
        overlay = overlay === undefined ? readOverlay() : overlay
        const pages = overlay?.browserPagesByWorkspace?.[tab.id]
        if (pages && pages.length > 0) {
          browserPagesByWorkspace ??= { ...layout.browserPagesByWorkspace }
          browserPagesByWorkspace[tab.id] = pages.every(
            (page) => page.browserRuntimeEnvironmentId === null
          )
            ? [...pages]
            : pages.map((page) => ({ ...page, browserRuntimeEnvironmentId: null }))
        }
      }
      return browserPagesByWorkspace ? { ...layout, browserPagesByWorkspace } : layout
    },
    forget: () => {},
    refilter: () => undefined,
    sync: () => {}
  }
}

export function projectRemoteOwnerChange(
  shareFrames: ReturnType<typeof createWindowShareFrames>,
  key: string,
  share: WorkspaceShare,
  layout: PublishedWorkspaceLayout | undefined
): WorkspaceLayoutRecordChange[] {
  if (share.kind === 'none' || !layout) {
    return shareFrames.drop(key) ? [{ key, change: 'removed' }] : []
  }
  const change = shareFrames.ownerChange(key, share, layout)
  if (
    change?.change === 'records' &&
    change.browserTabs?.set?.some((tab) => tab.clientHost?.desktopOnly)
  ) {
    return [{ key, change: 'layout', layout: shareFrames.whole(key, share, layout) }]
  }
  return change ? [change] : []
}

/** Lazy predicate for desktop-only browser tabs still live on the server outside `windowKey`'s share (e.g. popped out to a booting window). */
export function createDesktopOnlyHeldOutsideWindowCheck(
  cache: RemoteServerLayoutCache | undefined,
  shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
  envId: string,
  windowKey: string
): ((browserTabId: string) => boolean) | undefined {
  if (!cache?.hadLiveSnapshot) {
    return undefined
  }
  let heldOutside: Set<string> | undefined
  return (browserTabId: string): boolean => {
    if (!heldOutside) {
      heldOutside = new Set<string>()
      const hostId = toRuntimeExecutionHostId(envId)
      for (const key of cache.keys()) {
        const layout = cache.get(key)
        if (!layout?.browserTabs.length) {
          continue
        }
        const desktopTabIds = layout.browserTabs.filter((tab) => tab.clientHost?.desktopOnly)
        if (desktopTabIds.length === 0) {
          continue
        }
        const share = shareForWindow(windowKey, workspaceIdentityOf(hostId, key))
        if (share.kind === 'all') {
          continue
        }
        for (const { id } of desktopTabIds) {
          if (share.kind === 'none') {
            heldOutside.add(id)
            continue
          }
          const tabId = layout.tabs.find((tab) => tab.kind === 'browser' && tab.entityId === id)?.id
          const groupId = tabId
            ? layout.groups.find((group) => group.tabIds.includes(tabId))?.id
            : undefined
          if (groupId !== undefined && !share.groupIds.has(groupId)) {
            heldOutside.add(id)
          }
        }
      }
    }
    return heldOutside.has(browserTabId)
  }
}

export function applyRemoteDesktopOverlayPatch(
  layouts: Pick<RemoteServerLayoutManager, 'cacheFor' | 'shareForWindow' | 'partitions'>,
  envId: string,
  windowKey: string,
  patch: PureClientDesktopOverlayPatch
): boolean {
  return layouts.partitions.applyDesktopOverlayPatch(
    envId,
    windowKey,
    patch,
    createDesktopOnlyHeldOutsideWindowCheck(
      layouts.cacheFor(envId),
      layouts.shareForWindow,
      envId,
      windowKey
    )
  )
}
