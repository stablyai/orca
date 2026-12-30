// Reports pure-client handover settle and coordinates stream-scoped callbacks while the window-wide owner syncs overlays.

import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  hasFrozenPureClientOverlayOwner,
  registerFrozenOverlayPatchObserver
} from './frozen-pure-client-overlay-owner'
import {
  flushPureClientDesktopOverlay,
  registerPureClientOverlayHandlers,
  sendsPureClientOverlaysAtOnce
} from './pure-client-overlay-flush'
import { noteServerStreamClosed } from './stored-texts-known-here'

/** Not one whose last tab closed on the server: its texts are recovered here already. */
function goneWithTexts({
  workspacesGone = [],
  draftsRemove = [],
  draftsSet = {},
  draftsEnded = []
}: PureClientDesktopOverlayPatch): string[] {
  const left = draftsRemove.filter(
    (tabKey) => !draftsSet[tabKey]?.waiting && !draftsEnded.includes(tabKey)
  )
  return workspacesGone.filter((key) =>
    left.some((tabKey) => tabKey.startsWith(pureClientDraftTabKey(key, '')))
  )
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
  const showHiddenUnsavedFiles = createTabsForHiddenUnsavedFiles(environmentId, getState)
  const stopObserver = registerFrozenOverlayPatchObserver(environmentId, (patch) => {
    returnedTexts.noteGone(goneWithTexts(patch))
  })
  // Fallback overlay sync only when invoked standalone without the window-wide owner (unit tests).
  let fallbackSync: ReturnType<typeof createPureClientDesktopOverlaySync> | null = null
  let stopFallbackHandlers: (() => void) | null = null
  const ensureFallbackSync = (): ReturnType<typeof createPureClientDesktopOverlaySync> | null => {
    if (hasFrozenPureClientOverlayOwner()) {
      return null
    }
    if (!fallbackSync) {
      const sync = createPureClientDesktopOverlaySync(environmentId, {
        sendPatch: (envId, patch) => {
          returnedTexts.noteGone(goneWithTexts(patch))
          return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
        }
      })
      fallbackSync = sync
      stopFallbackHandlers = registerPureClientOverlayHandlers(environmentId, {
        flush: () => (frozen ? sync.flush(getState()) : Promise.resolve(true)),
        takeUnloadPatch: () => (frozen ? sync.takeUnloadPatch(getState()) : null)
      })
    }
    return fallbackSync
  }
  const disposeFallbackSync = (flushBeforeDispose?: AppState): void => {
    stopFallbackHandlers?.()
    stopFallbackHandlers = null
    fallbackSync?.dispose(flushBeforeDispose)
    fallbackSync = null
  }
  const flushOverlay = (): Promise<boolean> =>
    hasFrozenPureClientOverlayOwner()
      ? flushPureClientDesktopOverlay(environmentId)
      : frozen && fallbackSync
        ? fallbackSync.flush(getState())
        : Promise.resolve(true)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    setPureClientPartitionFrozen(environmentId, true)
    ensureFallbackSync()?.sync(getState(), true)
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
      const unsubLocal = onPureClientPartitionFrozenChanged((envId, isFrozen) => {
        if (envId !== environmentId) {
          return
        }
        if (isFrozen) {
          activateLocalFreeze()
        } else {
          frozen = false
        }
      })
      const unsubIpc = hasFrozenPureClientOverlayOwner()
        ? undefined
        : window.api?.session?.onPureClientFrozenChanged?.((event) => {
            if (event.environmentId === environmentId) {
              setPureClientPartitionFrozen(environmentId, event.frozen)
            }
          })
      stopFreezeWatch = () => {
        unsubLocal()
        unsubIpc?.()
      }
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
      if (live && frozen && !hasFrozenPureClientOverlayOwner()) {
        ensureFallbackSync()?.sync(state, sendsPureClientOverlaysAtOnce())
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
      showHiddenUnsavedFiles(keys)
    },
    unfreeze: (notifyMain) => {
      if (handoverReported || frozen) {
        handoverReported = false
        frozen = false
        clearFreezeWatch()
        if (notifyMain) {
          disposeFallbackSync()
          syncPureClientPartitionFreeze(environmentId, false, true)
        }
      }
    },
    close: (returnWorkspaces) => {
      closed = true
      stopObserver()
      clearFreezeWatch()
      disposeFallbackSync(!returnWorkspaces && frozen ? getState() : undefined)
      noteServerStreamClosed(environmentId)
    }
  }
}
