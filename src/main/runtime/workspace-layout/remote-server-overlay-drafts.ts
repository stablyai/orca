import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import {
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import {
  EDITOR_DRAFT_FIELDS,
  type EditorDraft
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { pickStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import {
  publishEditorDrafts,
  type PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  PureClientDesktopOverlay,
  PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedBrowserPage } from '#shared/workspace-session/workspace-session-state-types'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { attachEditorDrafts } from '../terminal/surface/window-layout-editor-drafts'
import type { createWindowShareFrames } from '../terminal/surface/window-layout-share-frames'
import { createDraftHeldOutsideWindowCheck } from './remote-server-draft-held-elsewhere'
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

/** The overlay's unsaved texts of a layout's files, keyed as the desktop names those files. */
function overlayEditorDrafts(
  overlay: PureClientDesktopOverlay | null,
  layout: PublishedWorkspaceLayout,
  environmentId: string
): Record<string, EditorDraft> | undefined {
  const files = overlay?.openFilesWithDrafts?.[layout.worktreeId]
  if (!files?.length) {
    return undefined
  }
  const drafts = Object.fromEntries(
    files.map((file) => [
      ownedEditorFileId(file.filePath, '', environmentId),
      pickStoredFields(file, EDITOR_DRAFT_FIELDS)
    ])
  )
  return publishEditorDrafts(
    layout.editorFiles.map((file) => ({ ...file, runtimeEnvironmentId: environmentId })),
    drafts
  )
}

/** Attach the overlay's unsaved texts and desktop-only browser pages onto fanned-out paired layouts. */
export function createRemoteOverlayDrafts(
  readOverlay: (() => PureClientDesktopOverlay | null) | undefined,
  environmentId: string
) {
  const withEditorDrafts = (layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout =>
    readOverlay && layout.editorFiles.length > 0
      ? attachEditorDrafts(layout, overlayEditorDrafts(readOverlay(), layout, environmentId))
      : layout
  return {
    attach: (_key: string, published: PublishedWorkspaceLayout): PublishedWorkspaceLayout => {
      const layout = withEditorDrafts(published)
      if (!readOverlay || layout.browserTabs.length === 0) {
        return layout
      }
      let overlay: PureClientDesktopOverlay | null | undefined
      let browserPagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
      let browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]> | undefined
      for (const tab of layout.browserTabs) {
        if (tab.clientHost?.desktopOnly) {
          if (layout.browserPagesByWorkspace?.[tab.id]?.length) {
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
          continue
        }
        overlay = overlay === undefined ? readOverlay() : overlay
        const overlayNotes = overlay?.browserAnnotationsByPageId
        if (!overlayNotes) {
          continue
        }
        const pageIds = tab.pageIds?.length ? tab.pageIds : [tab.id]
        for (const pageId of pageIds) {
          const notes = overlayNotes[pageId]
          if (notes?.length && !layout.browserAnnotationsByPageId?.[pageId]?.length) {
            browserAnnotationsByPageId ??= { ...layout.browserAnnotationsByPageId }
            browserAnnotationsByPageId[pageId] = [...notes]
          }
        }
      }
      if (!browserPagesByWorkspace && !browserAnnotationsByPageId) {
        return layout
      }
      return {
        ...layout,
        ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {}),
        ...(browserAnnotationsByPageId ? { browserAnnotationsByPageId } : {})
      }
    },
    forget: () => {},
    refilter: () => undefined,
    sync: () => {}
  }
}

function browserTabsNeedOverlayHydration(
  tabs: readonly PublishedWorkspaceLayout['browserTabs'][number][] | undefined,
  readOverlay: (() => PureClientDesktopOverlay | null) | undefined
): boolean {
  if (!tabs?.length) {
    return false
  }
  if (tabs.some((tab) => tab.clientHost?.desktopOnly)) {
    return true
  }
  const notes = readOverlay?.()?.browserAnnotationsByPageId
  if (!notes) {
    return false
  }
  return tabs.some((tab) =>
    (tab.pageIds?.length ? tab.pageIds : [tab.id]).some((pageId) => Boolean(notes[pageId]?.length))
  )
}

function upgradesOverlayBrowserRecordChange(
  shareFrames: ReturnType<typeof createWindowShareFrames>,
  key: string,
  share: WorkspaceShare,
  layout: PublishedWorkspaceLayout | undefined,
  change: WorkspaceLayoutRecordChange | null,
  readOverlay?: () => PureClientDesktopOverlay | null
): WorkspaceLayoutRecordChange | null {
  if (
    change?.change === 'records' &&
    share.kind !== 'none' &&
    layout &&
    browserTabsNeedOverlayHydration(change.browserTabs?.set, readOverlay)
  ) {
    return { key, change: 'layout', layout: shareFrames.whole(key, share, layout) }
  }
  return change
}

export function projectRemoteOwnerChange(
  shareFrames: ReturnType<typeof createWindowShareFrames>,
  key: string,
  share: WorkspaceShare,
  layout: PublishedWorkspaceLayout | undefined,
  readOverlay?: () => PureClientDesktopOverlay | null
): WorkspaceLayoutRecordChange[] {
  if (share.kind === 'none' || !layout) {
    if (!shareFrames.drop(key)) {
      return []
    }
    return layout
      ? [{ key, change: 'removed', reason: 'window-transfer' }]
      : [{ key, change: 'removed' }]
  }
  const change = upgradesOverlayBrowserRecordChange(
    shareFrames,
    key,
    share,
    layout,
    shareFrames.ownerChange(key, share, layout),
    readOverlay
  )
  return change ? [change] : []
}

/** Lazy predicate for desktop-only browser tabs still live on the server outside `windowKey`'s share (e.g. popped out to a booting window). */
function createDesktopOnlyHeldOutsideWindowCheck(
  cache: RemoteServerLayoutCache | undefined,
  shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
  envId: string,
  windowKey: string
): ((browserTabId: string) => boolean) | undefined {
  if (!cache?.hadLiveSnapshot) {
    return undefined
  }
  const hostId = toRuntimeExecutionHostId(envId)
  const shareByWorkspace = new Map<string, WorkspaceShare>()
  const heldByBrowserTab = new Map<string, boolean>()
  const shareOf = (workspaceKey: string): WorkspaceShare => {
    let share = shareByWorkspace.get(workspaceKey)
    if (!share) {
      share = shareForWindow(windowKey, workspaceIdentityOf(hostId, workspaceKey))
      shareByWorkspace.set(workspaceKey, share)
    }
    return share
  }
  return (browserTabId: string): boolean => {
    const cached = heldByBrowserTab.get(browserTabId)
    if (cached !== undefined) {
      return cached
    }
    let held = false
    for (const workspaceKey of cache.desktopOnlyBrowserTabWorkspaces(browserTabId)) {
      const share = shareOf(workspaceKey)
      if (share.kind === 'all') {
        continue
      }
      if (share.kind === 'none') {
        held = true
        break
      }
      const groupId = cache.desktopOnlyBrowserTabGroupId(workspaceKey, browserTabId)
      if (groupId !== undefined && !share.groupIds.has(groupId)) {
        held = true
        break
      }
    }
    heldByBrowserTab.set(browserTabId, held)
    return held
  }
}

/** Lazy predicate for browser pages still live on the server outside `windowKey`'s share (e.g. moved to another window). */
function createBrowserAnnotationHeldOutsideWindowCheck(
  cache: RemoteServerLayoutCache | undefined,
  shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
  envId: string,
  windowKey: string
): ((pageId: string) => boolean) | undefined {
  if (!cache?.hadLiveSnapshot) {
    return undefined
  }
  const hostId = toRuntimeExecutionHostId(envId)
  const shareByWorkspace = new Map<string, WorkspaceShare>()
  const shareOf = (workspaceKey: string): WorkspaceShare => {
    let share = shareByWorkspace.get(workspaceKey)
    if (!share) {
      share = shareForWindow(windowKey, workspaceIdentityOf(hostId, workspaceKey))
      shareByWorkspace.set(workspaceKey, share)
    }
    return share
  }
  return (pageId: string): boolean => {
    for (const { key: workspaceKey, layout } of cache.snapshot()) {
      const browserTab = layout.browserTabs.find((tab) =>
        (tab.pageIds?.length ? tab.pageIds : [tab.id]).includes(pageId)
      )
      if (!browserTab) {
        continue
      }
      const share = shareOf(workspaceKey)
      if (share.kind === 'all') {
        continue
      }
      if (share.kind === 'none') {
        return true
      }
      const entry = layout.tabs.find(
        (tab) => tab.kind === 'browser' && tab.entityId === browserTab.id
      )
      const groupId = entry
        ? layout.groups.find((group) => group.tabIds.includes(entry.id))?.id
        : undefined
      if (groupId !== undefined && !share.groupIds.has(groupId)) {
        return true
      }
    }
    return false
  }
}

export function isHiddenDesktopOnlyOverviewTab(
  published: PublishedWorkspaceLayout,
  browserTab: PublishedWorkspaceLayout['browserTabs'][number] | undefined,
  desktopOverlay: PureClientDesktopOverlay | null | undefined,
  ownHostClientId: string | null | undefined
): boolean {
  if (!browserTab?.clientHost?.desktopOnly) {
    return false
  }
  const wrongDesktop =
    ownHostClientId != null && browserTab.clientHost.browserHostClientId !== ownHostClientId
  const unbacked =
    desktopOverlay !== undefined &&
    !desktopOverlay?.browserPagesByWorkspace?.[browserTab.id]?.length &&
    !published.browserTabStates?.[browserTab.id] &&
    !published.browserPagesByWorkspace?.[browserTab.id]?.length
  return wrongDesktop || unbacked
}

export function remoteOverviewBrowserTitle(
  tab: { readonly kind: string; readonly customTitle?: string | null },
  browserTab: PublishedWorkspaceLayout['browserTabs'][number] | undefined,
  desktopOverlay: PureClientDesktopOverlay | null | undefined,
  fallback: string
): string {
  if (tab.kind !== 'browser' || tab.customTitle?.trim() || browserTab?.label?.trim()) {
    return fallback
  }
  return (
    (browserTab && desktopOverlay?.browserPagesByWorkspace?.[browserTab.id]?.[0]?.title?.trim()) ||
    fallback
  )
}

export function projectRemoteRecordChanges(
  shareFrames: ReturnType<typeof createWindowShareFrames>,
  shareOf: (key: string) => WorkspaceShare,
  getLayout: (key: string) => PublishedWorkspaceLayout | undefined,
  changes: readonly WorkspaceLayoutRecordChange[],
  readOverlay?: () => PureClientDesktopOverlay | null
): WorkspaceLayoutRecordChange[] {
  const out: WorkspaceLayoutRecordChange[] = []
  for (const change of changes) {
    const projected = shareFrames.project(change)
    if (!projected) {
      continue
    }
    if (
      projected.change === 'records' &&
      browserTabsNeedOverlayHydration(projected.browserTabs?.set, readOverlay)
    ) {
      const share = shareOf(change.key)
      const layout = share.kind !== 'none' ? getLayout(change.key) : undefined
      if (share.kind !== 'none' && layout) {
        out.push({
          key: change.key,
          change: 'layout',
          layout: shareFrames.whole(change.key, share, layout)
        })
        continue
      }
    }
    out.push(projected)
  }
  return out
}

export function runtimeEnvIdOf(hostId: string | null | undefined): string | null {
  const parsed = parseExecutionHostId(normalizeExecutionHostId(hostId) ?? '')
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

export function applyRemoteDesktopOverlayPatch(
  layouts: Pick<RemoteServerLayoutManager, 'cacheFor' | 'shareForWindow' | 'partitions'>,
  envId: string,
  windowKey: string,
  patch: PureClientDesktopOverlayPatch
): boolean {
  const hasBrowserRemoval =
    (patch.browserPagesRemove?.length ?? 0) > 0 || (patch.browserTabMetaRemove?.length ?? 0) > 0
  const hasAnnotationRemoval = (patch.browserAnnotationsRemove?.length ?? 0) > 0
  const texts = patch.draftsRemove?.length
    ? layouts.partitions.readDesktopOverlay(envId)?.openFilesWithDrafts
    : undefined
  const isMovedText = (workspaceKey: string, filePath: string | undefined): boolean =>
    texts?.[workspaceKey]?.some(
      (file) => file.filePath === filePath && file.fromProjectMove === true
    ) ?? false
  const window = [layouts.cacheFor(envId), layouts.shareForWindow, envId, windowKey] as const
  return layouts.partitions.applyDesktopOverlayPatch(envId, windowKey, patch, {
    browserTab: hasBrowserRemoval ? createDesktopOnlyHeldOutsideWindowCheck(...window) : undefined,
    browserAnnotation: hasAnnotationRemoval
      ? createBrowserAnnotationHeldOutsideWindowCheck(...window)
      : undefined,
    draft: patch.draftsRemove?.length
      ? createDraftHeldOutsideWindowCheck(...window, isMovedText)
      : undefined,
    layoutOf: (key) => layouts.cacheFor(envId)?.get(key)
  })
}
