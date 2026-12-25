// Freezes a pure-client server's stored partition and sends its desktop overlay while this window draws it.

import type { AppState } from '@/store/types'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'

const frozenOverlayFlushes = new Set<() => void>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along. */
export function flushPureClientDesktopOverlays(): void {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  frozenOverlayFlushes.forEach((flush) => flush())
}

export function createPureClientFreezeController(
  environmentId: string,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  onStoreChange: (state: AppState, live: boolean) => void
  /** Sends at once what a frame brought or took, so main's copy follows the tab. */
  flush: () => void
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
        overlaySync.sync(state, performance.now() < sendAtOnceUntil)
      }
    },
    flush: flushOverlay,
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
