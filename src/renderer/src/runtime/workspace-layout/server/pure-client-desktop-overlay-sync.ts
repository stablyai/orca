// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch,
  PureClientTabSelection
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import {
  diffBrowserOverlayEntries,
  diffDraftOverlayEntries,
  diffTabSelectionEntries,
  type TrackedDraft,
  type TrackedPages
} from './pure-client-desktop-overlay-diff'

export const DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS = 500

export type PureClientDesktopOverlaySyncOptions = {
  readonly debounceMs?: number
  readonly readStateForUnload?: () => AppState | null
  readonly sendPatch?: (environmentId: string, patch: PureClientDesktopOverlayPatch) => void
}

export function createPureClientDesktopOverlaySync(
  environmentId: string,
  options?: PureClientDesktopOverlaySyncOptions
): {
  sync: (state: AppState, force?: boolean) => void
  flush: (state: AppState) => void
  dispose: (flushStateBeforeDispose?: AppState) => void
} {
  const debounceMs = options?.debounceMs ?? DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS
  const sendPatch =
    options?.sendPatch ??
    ((envId: string, patch: PureClientDesktopOverlayPatch) => {
      void window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)?.catch?.(() => {})
    })

  let lastSeenPages: AppState['browserPagesByWorkspace'] | null = null
  let lastSeenHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let lastSeenAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  let lastSeenBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let lastSeenOpenFiles: AppState['openFiles'] | null = null
  let lastSeenDrafts: AppState['editorDrafts'] | null = null
  let lastSeenStranded: AppState['strandedEditorDrafts'] | null = null
  let lastSeenGroups: AppState['groupsByWorktree'] | null = null
  let lastSeenActiveGroups: AppState['activeGroupIdByWorktree'] | null = null
  let flushedPages: AppState['browserPagesByWorkspace'] | null = null
  let flushedHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let flushedAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  let flushedBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let flushedOpenFiles: AppState['openFiles'] | null = null
  let flushedDrafts: AppState['editorDrafts'] | null = null
  let flushedStranded: AppState['strandedEditorDrafts'] | null = null
  let flushedGroups: AppState['groupsByWorktree'] | null = null
  let flushedActiveGroups: AppState['activeGroupIdByWorktree'] | null = null

  let initializedSent = false
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()
  const sentSelection = new Map<string, PureClientTabSelection>()

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flushState = (state: AppState): void => {
    clearTimer()
    pendingState = null
    let draftPatch: Pick<PureClientDesktopOverlayPatch, 'draftsSet' | 'draftsRemove'> = {}
    if (
      !initializedSent ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts ||
      state.strandedEditorDrafts !== flushedStranded
    ) {
      flushedOpenFiles = state.openFiles
      flushedDrafts = state.editorDrafts
      flushedStranded = state.strandedEditorDrafts
      draftPatch = diffDraftOverlayEntries(state, environmentId, sentDrafts, !initializedSent)
    }
    let browserPatch: Pick<
      PureClientDesktopOverlayPatch,
      'browserPagesSet' | 'browserPagesRemove' | 'browserTabMetaSet' | 'browserTabMetaRemove'
    > = {}
    if (
      !initializedSent ||
      state.browserPagesByWorkspace !== flushedPages ||
      state.remoteBrowserPageHandlesByPageId !== flushedHandles ||
      state.browserAnnotationsByPageId !== flushedAnnotations ||
      state.browserTabsByWorktree !== flushedBrowserTabs
    ) {
      flushedPages = state.browserPagesByWorkspace
      flushedHandles = state.remoteBrowserPageHandlesByPageId
      flushedAnnotations = state.browserAnnotationsByPageId
      flushedBrowserTabs = state.browserTabsByWorktree
      browserPatch = diffBrowserOverlayEntries(state, environmentId, sentPages, sentMeta)
    }
    let selectionPatch: Pick<PureClientDesktopOverlayPatch, 'tabSelectionSet'> = {}
    if (
      !initializedSent ||
      state.groupsByWorktree !== flushedGroups ||
      state.activeGroupIdByWorktree !== flushedActiveGroups
    ) {
      flushedGroups = state.groupsByWorktree
      flushedActiveGroups = state.activeGroupIdByWorktree
      selectionPatch = diffTabSelectionEntries(state, environmentId, sentSelection)
    }
    const patch: PureClientDesktopOverlayPatch = {
      ...draftPatch,
      ...browserPatch,
      ...selectionPatch
    }
    initializedSent = true
    if (Object.keys(patch).length === 0) {
      return
    }
    sendPatch(environmentId, patch)
  }

  const flush = (state: AppState): void => {
    if (
      pendingState !== null ||
      state.browserPagesByWorkspace !== flushedPages ||
      state.remoteBrowserPageHandlesByPageId !== flushedHandles ||
      state.browserAnnotationsByPageId !== flushedAnnotations ||
      state.browserTabsByWorktree !== flushedBrowserTabs ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts ||
      state.strandedEditorDrafts !== flushedStranded ||
      state.groupsByWorktree !== flushedGroups ||
      state.activeGroupIdByWorktree !== flushedActiveGroups
    ) {
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      lastSeenStranded = state.strandedEditorDrafts
      lastSeenGroups = state.groupsByWorktree
      lastSeenActiveGroups = state.activeGroupIdByWorktree
      flushState(state)
    }
  }

  const onBeforeUnload = (): void => {
    const state = options?.readStateForUnload?.()
    if (state) {
      flush(state)
    }
  }
  const hasUnloadListener =
    Boolean(options?.readStateForUnload) &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  if (hasUnloadListener) {
    window.addEventListener('beforeunload', onBeforeUnload)
  }

  return {
    sync: (state, force = false) => {
      if (
        !force &&
        state.browserPagesByWorkspace === lastSeenPages &&
        state.remoteBrowserPageHandlesByPageId === lastSeenHandles &&
        state.browserAnnotationsByPageId === lastSeenAnnotations &&
        state.browserTabsByWorktree === lastSeenBrowserTabs &&
        state.openFiles === lastSeenOpenFiles &&
        state.editorDrafts === lastSeenDrafts &&
        state.strandedEditorDrafts === lastSeenStranded &&
        state.groupsByWorktree === lastSeenGroups &&
        state.activeGroupIdByWorktree === lastSeenActiveGroups
      ) {
        return
      }
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      lastSeenStranded = state.strandedEditorDrafts
      lastSeenGroups = state.groupsByWorktree
      lastSeenActiveGroups = state.activeGroupIdByWorktree
      if (force || debounceMs <= 0) {
        flushState(state)
        return
      }
      pendingState = state
      clearTimer()
      timer = setTimeout(() => {
        timer = null
        if (pendingState) {
          flushState(pendingState)
        }
      }, debounceMs)
    },
    flush,
    dispose: (flushBeforeDispose) => {
      if (hasUnloadListener) {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
      if (flushBeforeDispose) {
        flush(flushBeforeDispose)
      }
      clearTimer()
      pendingState = null
    }
  }
}

const frozenOverlayFlushes = new Set<() => void>()

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along. */
export function flushPureClientDesktopOverlays(): void {
  frozenOverlayFlushes.forEach((flush) => flush())
}

export function createPureClientFreezeController(
  environmentId: string,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  onStoreChange: (state: AppState, live: boolean) => void
  unfreeze: (notifyMain: boolean) => void
  close: (returnWorkspaces: boolean) => void
} {
  let handoverReported = false
  let frozen = false
  let closed = false
  let stopFreezeWatch: (() => void) | null = null
  const overlaySync = createPureClientDesktopOverlaySync(environmentId, {
    readStateForUnload: () => (frozen ? getState() : null)
  })
  const flushOverlay = (): void => {
    if (frozen) {
      overlaySync.flush(getState())
    }
  }
  frozenOverlayFlushes.add(flushOverlay)
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    setPureClientPartitionFrozen(environmentId, true)
    overlaySync.sync(getState(), true)
  }
  const clearFreezeWatch = (): void => {
    stopFreezeWatch?.()
    stopFreezeWatch = null
  }
  return {
    settle: (live, hasPendingHandover) => {
      if (!live || hasPendingHandover || handoverReported) {
        return
      }
      handoverReported = true
      clearFreezeWatch()
      stopFreezeWatch =
        window.api?.session?.onPureClientFrozenChanged?.((event) => {
          if (event.environmentId !== environmentId) {
            return
          }
          if (event.frozen) {
            activateLocalFreeze()
          } else if (frozen) {
            frozen = false
            setPureClientPartitionFrozen(environmentId, false)
          }
        }) ?? null
      const report = window.api?.session?.setPureClientFrozen?.(environmentId, true)
      if (!report) {
        activateLocalFreeze()
        return
      }
      void Promise.resolve(report)
        .then((confirmed) => {
          // Stay unfrozen locally while main waits on another window's pending handover.
          if (confirmed !== false) {
            activateLocalFreeze()
          }
        })
        .catch(() => {})
    },
    onStoreChange: (state, live) => {
      if (live && frozen) {
        overlaySync.sync(state)
      }
    },
    unfreeze: (notifyMain) => {
      if (handoverReported || frozen) {
        handoverReported = false
        frozen = false
        clearFreezeWatch()
        overlaySync.dispose()
        syncPureClientPartitionFreeze(environmentId, false, notifyMain)
      }
    },
    close: (returnWorkspaces) => {
      closed = true
      frozenOverlayFlushes.delete(flushOverlay)
      clearFreezeWatch()
      overlaySync.dispose(!returnWorkspaces && frozen ? getState() : undefined)
    }
  }
}
