// Incrementally push desktop-only view content (local webview pages and unsaved editor drafts) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab (M1, S3).

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { createOverlayPatchSender } from './pure-client-desktop-overlay-sender'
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
  /** Resolves false (or rejects) when main did not take the patch; it is then kept and retried. */
  readonly sendPatch?: (
    environmentId: string,
    patch: PureClientDesktopOverlayPatch
  ) => Promise<boolean | void> | boolean | void
}

export function createPureClientDesktopOverlaySync(
  environmentId: string,
  options?: PureClientDesktopOverlaySyncOptions
): {
  sync: (state: AppState, force?: boolean) => void
  flush: (state: AppState) => void
  /** Sends what `state` changed now; true once main holds everything this window sent. */
  settle: (state: AppState) => Promise<boolean>
  dispose: (flushStateBeforeDispose?: AppState) => void
} {
  const debounceMs = options?.debounceMs ?? DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS
  const sender = createOverlayPatchSender(
    environmentId,
    options?.sendPatch ??
      ((envId, patch) => window.api?.session?.savePureClientDesktopOverlay?.(envId, patch))
  )
  const sendPatch = (_envId: string, patch: PureClientDesktopOverlayPatch): void =>
    sender.send(patch)

  let lastSeenPages: AppState['browserPagesByWorkspace'] | null = null
  let lastSeenHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let lastSeenAnnotations: AppState['browserAnnotationsByPageId'] | null = null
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

  const flushState = (state: AppState): void => {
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
    let browserPatch: ReturnType<typeof diffBrowserOverlayEntries> = {}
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
      state.editorDrafts !== flushedDrafts
    ) {
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      flushState(state)
    }
  }

  // A closing window sends what waits behind an unsettled save now: close does not wait for it.
  const onBeforeUnload = (): void => {
    const state = options?.readStateForUnload?.()
    if (state) {
      flush(state)
    }
    sender.sendWaitingNow()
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
        state.editorDrafts === lastSeenDrafts
      ) {
        return
      }
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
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
    settle: (state) => {
      flush(state)
      return sender.settled()
    },
    dispose: (flushBeforeDispose) => {
      if (hasUnloadListener) {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
      if (flushBeforeDispose) {
        flush(flushBeforeDispose)
        sender.sendWaitingNow()
      }
      clearTimer()
      sender.stopRetrying()
      pendingState = null
    }
  }
}

/** The overlay of each paired server this window has frozen, by environment. */
const frozenOverlays = new Map<string, (state: AppState) => Promise<boolean>>()

/** True once main holds this window's desktop-only state for every frozen environment named. */
export async function settleFrozenDesktopOverlays(
  environmentIds: Iterable<string>,
  state: AppState
): Promise<boolean> {
  const settles = [...new Set(environmentIds)].flatMap((id) => {
    const settle = frozenOverlays.get(id)
    return settle ? [settle(state)] : []
  })
  return (await Promise.all(settles)).every(Boolean)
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
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    setPureClientPartitionFrozen(environmentId, true)
    frozenOverlays.set(environmentId, overlaySync.settle)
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
            frozenOverlays.delete(environmentId)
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
          // R4-1: stay unfrozen locally while main waits on another window's pending handover.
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
        frozenOverlays.delete(environmentId)
        clearFreezeWatch()
        overlaySync.dispose()
        syncPureClientPartitionFreeze(environmentId, false, notifyMain)
      }
    },
    close: (returnWorkspaces) => {
      closed = true
      frozenOverlays.delete(environmentId)
      clearFreezeWatch()
      overlaySync.dispose(!returnWorkspaces && frozen ? getState() : undefined)
    }
  }
}
