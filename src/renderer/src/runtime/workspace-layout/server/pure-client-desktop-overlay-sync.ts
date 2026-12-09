// Incrementally push desktop-only view content (local webview pages and unsaved editor drafts) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab (M1, S3).

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import {
  diffBrowserOverlayEntries,
  diffDraftOverlayEntries,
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
  let lastSeenBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let lastSeenOpenFiles: AppState['openFiles'] | null = null
  let lastSeenDrafts: AppState['editorDrafts'] | null = null
  let flushedPages: AppState['browserPagesByWorkspace'] | null = null
  let flushedHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let flushedAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  let flushedBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let flushedOpenFiles: AppState['openFiles'] | null = null
  let flushedDrafts: AppState['editorDrafts'] | null = null

  let initializedSent = false
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flushState = (state: AppState, forceInit = false): void => {
    clearTimer()
    pendingState = null
    let draftPatch: Pick<PureClientDesktopOverlayPatch, 'draftsSet' | 'draftsRemove'> = {}
    if (
      !initializedSent ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts
    ) {
      flushedOpenFiles = state.openFiles
      flushedDrafts = state.editorDrafts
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
    const patch: PureClientDesktopOverlayPatch = { ...draftPatch, ...browserPatch }
    const hasChanges = Object.keys(patch).length > 0
    const sendInit = !initializedSent && (forceInit || hasChanges)
    if (sendInit) {
      initializedSent = true
    }
    if (!sendInit && !hasChanges) {
      return
    }
    sendPatch(environmentId, sendInit ? { draftsInitialized: true, ...patch } : patch)
  }

  const flush = (state: AppState): void => {
    if (
      pendingState !== null ||
      state.browserPagesByWorkspace !== flushedPages ||
      state.browserTabsByWorktree !== flushedBrowserTabs ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts
    ) {
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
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
        state.browserTabsByWorktree === lastSeenBrowserTabs &&
        state.openFiles === lastSeenOpenFiles &&
        state.editorDrafts === lastSeenDrafts
      ) {
        return
      }
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      if (force || debounceMs <= 0) {
        flushState(state, force)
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

export function createPureClientFreezeController(
  environmentId: string,
  pureClient: boolean,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  onStoreChange: (state: AppState, live: boolean) => void
  unfreeze: (notifyMain: boolean) => void
  close: (returnWorkspaces: boolean) => void
} {
  let frozen = false
  const overlaySync = pureClient
    ? createPureClientDesktopOverlaySync(environmentId, {
        readStateForUnload: () => (frozen ? getState() : null)
      })
    : null
  return {
    settle: (live, hasPendingHandover) => {
      if (pureClient && live && !hasPendingHandover && !frozen) {
        frozen = true
        syncPureClientPartitionFreeze(environmentId, true)
        overlaySync?.sync(getState(), true)
      }
    },
    onStoreChange: (state, live) => {
      if (live && frozen) {
        overlaySync?.sync(state)
      }
    },
    unfreeze: (notifyMain) => {
      if (pureClient && frozen) {
        frozen = false
        overlaySync?.dispose()
        syncPureClientPartitionFreeze(environmentId, false, notifyMain)
      }
    },
    close: (returnWorkspaces) => {
      overlaySync?.dispose(!returnWorkspaces && frozen ? getState() : undefined)
    }
  }
}
