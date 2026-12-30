// Freezes a pure-client server's stored partition and sends its desktop overlay while this window draws it.

import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { syncPureClientPartitionFreeze } from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { heldDraftEntries } from './held-draft-entries'
import {
  createPureClientDesktopOverlaySync,
  type UnsentLeftTexts
} from './pure-client-desktop-overlay-sync'
import {
  registerPureClientOverlayFlush,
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

const active = new Map<string, UnsentLeftTexts>()
const recovering = new Map<string, UnsentLeftTexts>()
let flushRecovering = () => Promise.resolve(true)

export function onOverlayBackendConnection(connected: boolean, getState: () => AppState): void {
  if (!connected) {
    active.forEach((left, id) => recovering.set(id, left))
    flushRecovering = () => Promise.resolve(false)
    return
  }
  // The local store is back. The server may never reconnect to send another frame.
  let pending: { fields: readonly unknown[]; result: Promise<boolean> } | undefined
  flushRecovering = () => {
    if (!recovering.size) {
      return pending?.result ?? Promise.resolve(true)
    }
    const state = getState()
    const fields = [state.openFiles, state.editorDrafts, state.strandedEditorDrafts]
    if (pending && sameValues(pending.fields, fields)) {
      return pending.result
    }
    const writes = [...recovering].map(async ([id, left]) => {
      const texts = new Map([...left].map(([key, { file }]) => [key, file]))
      heldDraftEntries(state, id).drafts.forEach((file, key) => texts.set(key, file))
      if (!texts.size) {
        return true
      }
      const draftsSet = Object.fromEntries(
        [...texts].map(([key, file]) => [key, { ...file, startedHere: true as const }])
      )
      const save = window.api.session.savePureClientDesktopOverlay
      if (!save) {
        return false
      }
      await save(id, { draftsSet })
      return true
    })
    const result = Promise.allSettled(writes).then((results) => {
      if (pending?.fields === fields) {
        pending = undefined
      }
      return results.every((result) => result.status === 'fulfilled' && result.value)
    })
    pending = { fields, result }
    return result
  }
  void flushRecovering()
}

registerPureClientOverlayFlush(() => flushRecovering())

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
  const leftTexts =
    typeof window !== 'undefined' && window.api?.ssh?.onBackendConnectionChanged
      ? (recovering.get(environmentId) ?? new Map())
      : undefined
  if (recovering.has(environmentId)) {
    // Include typing between the local restart and this server's first frame.
    void flushRecovering()
  }
  const overlaySync = createPureClientDesktopOverlaySync(environmentId, {
    leftTexts,
    afterBackendLoss: recovering.has(environmentId),
    readStateForUnload: () => (frozen ? getState() : null),
    sendPatch: (envId, patch) => {
      returnedTexts.noteGone(goneWithTexts(patch))
      return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
    }
  })
  const flushOverlay = (): Promise<boolean> =>
    frozen ? overlaySync.flush(getState()) : Promise.resolve(true)
  const stopFlushing = registerPureClientOverlayFlush(flushOverlay)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    if (leftTexts) {
      active.set(environmentId, leftTexts)
      recovering.delete(environmentId)
    }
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
        overlaySync.sync(state, sendsPureClientOverlaysAtOnce())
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
        overlaySync.dispose()
        syncPureClientPartitionFreeze(environmentId, false, notifyMain)
      }
    },
    close: (returnWorkspaces) => {
      closed = true
      active.delete(environmentId)
      stopFlushing()
      clearFreezeWatch()
      overlaySync.dispose(!returnWorkspaces && frozen ? getState() : undefined)
      noteServerStreamClosed(environmentId)
    }
  }
}
