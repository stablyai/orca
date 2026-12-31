// Reports pure-client handover settle and coordinates stream-scoped callbacks while the window-wide owner syncs overlays.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDraft,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  onPureClientPartitionFrozenChanged,
  onPureClientPartitionUnfrozen,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { recoveringTexts, syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { heldDraftEntries } from './held-draft-entries'
import {
  DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS,
  type UnsentLeftTexts
} from './pure-client-desktop-overlay-sync'
import {
  activeBackendOverlaySync,
  flushPureClientDesktopOverlay,
  registerFrozenOverlayPatchObserver,
  registerPureClientOverlayHandlers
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

let pause: ReturnType<typeof setTimeout> | undefined
let flushRecovering: (() => Promise<boolean>) | undefined = () => Promise.resolve(true)
let unsubRecoveringUnfreeze: (() => void) | null = null

const syncRecoveringUnfreeze = (): void => {
  if (recoveringTexts.size > 0 && !unsubRecoveringUnfreeze) {
    unsubRecoveringUnfreeze = onPureClientPartitionUnfrozen((id) => {
      recoveringTexts.get(id)?.clear()
      recoveringTexts.delete(id)
      activeBackendOverlaySync.delete(id)
      syncRecoveringUnfreeze()
    })
  } else if (!recoveringTexts.size && unsubRecoveringUnfreeze) {
    unsubRecoveringUnfreeze()
    unsubRecoveringUnfreeze = null
  }
}

export function scheduleRecoveringTexts(): void {
  if (recoveringTexts.size && flushRecovering) {
    clearTimeout(pause)
    pause = setTimeout(() => void flushRecovering?.(), DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS)
  }
}

export function onOverlayBackendConnection(connected: boolean, getState: () => AppState): void {
  if (!connected) {
    activeBackendOverlaySync.forEach(({ leftTexts }, id) => recoveringTexts.set(id, leftTexts))
    syncRecoveringUnfreeze()
    clearTimeout(pause)
    flushRecovering = undefined
    return
  }
  const sent = new WeakMap<UnsentLeftTexts, Map<string, PureClientDraft>>()
  const pending = new Set<Promise<void>>()
  flushRecovering = async () => {
    clearTimeout(pause)
    const state = getState()
    for (const [id, left] of recoveringTexts) {
      const last = sent.get(left) ?? new Map<string, PureClientDraft>()
      sent.set(left, last)
      const texts = new Map([...left].map(([key, { file }]) => [key, file]))
      heldDraftEntries(state, id).drafts.forEach((file, key) => texts.set(key, file))
      const changed = [...texts].filter(([k, v]) => !structuralValuesEqual(last.get(k), v))
      if (!changed.length) {
        continue
      }
      const draftsSet = Object.fromEntries(
        changed.map(([key, file]) => [key, { ...file, startedHere: true as const }])
      )
      changed.forEach(([key, file]) => last.set(key, file))
      const save = async () => window.api.session.savePureClientDesktopOverlay!(id, { draftsSet })
      const write = save()
        .catch((error) => {
          for (const [key, file] of changed) {
            if (last.get(key) === file) {
              last.delete(key)
            }
          }
          throw error
        })
        .finally(() => pending.delete(write))
      pending.add(write)
    }
    return (await Promise.allSettled(pending)).every((result) => result.status === 'fulfilled')
  }
  void flushRecovering()
}

registerPureClientOverlayHandlers('', {
  flush: () => flushRecovering?.() ?? Promise.resolve(false)
})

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
  const recovery = recoveringTexts.get(environmentId)
  const backend = typeof window !== 'undefined' && window.api?.ssh?.onBackendConnectionChanged
  const leftTexts = backend ? (recovery ?? new Map()) : undefined
  if (recovery) {
    void flushRecovering?.()
  }
  const stopObserver = registerFrozenOverlayPatchObserver(environmentId, (patch) => {
    returnedTexts.noteGone(goneWithTexts(patch))
  })
  const flushOverlay = (): Promise<boolean> => flushPureClientDesktopOverlay(environmentId)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  const clearRecovery = (): void => {
    leftTexts?.clear()
    activeBackendOverlaySync.delete(environmentId)
    recoveringTexts.delete(environmentId)
    syncRecoveringUnfreeze()
  }
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    if (leftTexts) {
      activeBackendOverlaySync.set(environmentId, {
        leftTexts,
        afterBackendLoss: Boolean(recovery)
      })
      recoveringTexts.delete(environmentId)
      syncRecoveringUnfreeze()
    }
    setPureClientPartitionFrozen(environmentId, true)
    void (leftTexts?.size && flushOverlay())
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
      stopFreezeWatch = onPureClientPartitionFrozenChanged((envId, isFrozen) => {
        if (envId !== environmentId) {
          return
        }
        if (isFrozen) {
          activateLocalFreeze()
        } else {
          frozen = false
          clearRecovery()
        }
      })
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
    onStoreChange: (state, _live) => {
      redrawRelisted(state)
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
        if (notifyMain) {
          clearRecovery()
        }
        clearFreezeWatch()
        if (notifyMain) {
          syncPureClientPartitionFreeze(environmentId, false, true)
        }
      }
    },
    close: (_returnWorkspaces) => {
      closed = true
      activeBackendOverlaySync.delete(environmentId)
      stopObserver()
      clearFreezeWatch()
      noteServerStreamClosed(environmentId)
    }
  }
}
