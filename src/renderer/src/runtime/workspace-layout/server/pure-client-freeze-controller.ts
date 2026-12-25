// Freezes a pure-client server's stored partition and sends its desktop overlay while this window draws it.

import type { AppState } from '@/store/types'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { noteServerStreamClosed } from './stored-texts-known-here'

const frozenOverlayFlushes = new Set<() => Promise<boolean>>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along.
 *  False when one did not arrive; the next flush sends it again. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  const arrived = await Promise.all([...frozenOverlayFlushes].map((flush) => flush()))
  return !arrived.includes(false)
}

export function createPureClientFreezeController(
  environmentId: string,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  onStoreChange: (state: AppState, live: boolean) => void
  /** Sends at once when a frame brought or took a file, so main's copy follows the tab. */
  onFrameDrawn: (keys: readonly string[]) => void
  unfreeze: (notifyMain: boolean) => void
  close: (returnWorkspaces: boolean) => void
} {
  let handoverReported = false
  let frozen = false
  let closed = false
  let stopFreezeWatch: (() => void) | null = null
  let filesAtLastFrame: readonly unknown[] = []
  const returnedTexts = createReturnedWorkspaceTexts(environmentId)
  const overlaySync = createPureClientDesktopOverlaySync(environmentId, {
    readStateForUnload: () => (frozen ? getState() : null),
    sendPatch: (envId, patch) => {
      returnedTexts.noteGone(patch.workspacesGone ?? [])
      return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
    }
  })
  const flushOverlay = (): Promise<boolean> =>
    frozen ? overlaySync.flush(getState()) : Promise.resolve(true)
  frozenOverlayFlushes.add(flushOverlay)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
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
      redrawRelisted(state)
      if (live && frozen) {
        overlaySync.sync(state, performance.now() < sendAtOnceUntil)
      }
    },
    onFrameDrawn: (keys) => {
      const { openFiles, frameEditorDraftsByFileId } = getState()
      // With the text each took from a frame: main learns this window has it before it is typed on.
      const files = openFiles.flatMap((file) => [
        file.id,
        frameEditorDraftsByFileId?.[file.id]?.draft
      ])
      if (!sameValues(files, filesAtLastFrame)) {
        filesAtLastFrame = files
        void flushOverlay()
      }
      void returnedTexts.recover(keys)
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
      noteServerStreamClosed(environmentId, returnWorkspaces)
    }
  }
}
