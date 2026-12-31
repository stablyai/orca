// Freezes a pure-client server's stored partition and sends its desktop overlay while this window draws it.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDraft,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  listFrozenPureClientEnvs,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import {
  ensureRecoveringTexts,
  forgetRecoveringTexts,
  heldRecoveryEnvs,
  recoveringTexts,
  syncPureClientPartitionFreeze
} from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { heldDraftEntries } from './held-draft-entries'
import { DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS } from './pure-client-desktop-overlay-sync'
import {
  flushPureClientDesktopOverlay,
  hasActiveFrozenOverlaySync,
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

export function scheduleRecoveringTexts(): void {
  const open = [...recoveringTexts.keys()].some((id) => !hasActiveFrozenOverlaySync(id))
  if (flushRecovering && open) {
    clearTimeout(pause)
    pause = setTimeout(() => void flushRecovering?.(), DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS)
  }
}

export function onOverlayBackendConnection(connected: boolean, getState: () => AppState): void {
  if (!connected) {
    listFrozenPureClientEnvs().forEach((id) => ensureRecoveringTexts(id, true))
    clearTimeout(pause)
    flushRecovering = undefined
    return
  }
  const sent = new Map<string, Map<string, PureClientDraft>>()
  const pending = new Set<Promise<void>>()
  const busy = new Map<string, number>()
  flushRecovering = async () => {
    clearTimeout(pause)
    const state = getState()
    for (const [id, left] of recoveringTexts) {
      const owned = hasActiveFrozenOverlaySync(id)
      const last = sent.get(id) ?? sent.set(id, new Map()).get(id)!
      const texts = new Map([...left].map(([key, { file }]) => [key, file]))
      if (!owned || heldRecoveryEnvs.has(id)) {
        heldDraftEntries(state, id).drafts.forEach((f, k) => texts.set(k, f))
      }
      const changed = [...texts].filter(([k, v]) => !structuralValuesEqual(last.get(k), v))
      if (!changed.length) {
        const clr = owned && !busy.get(id)
        void (clr && heldRecoveryEnvs.delete(id))
        void (clr && !left.size && recoveringTexts.get(id) === left && forgetRecoveringTexts(id))
        continue
      }
      const snap = new Map(changed.flatMap(([k]) => (left.has(k) ? [[k, left.get(k)!]] : [])))
      const draftsSet = Object.fromEntries(
        changed.map(([key, file]) => [key, { ...file, startedHere: true as const }])
      )
      changed.forEach(([key, file]) => last.set(key, file))
      busy.set(id, (busy.get(id) ?? 0) + 1)
      const save = async () => {
        if ((await window.api.session.savePureClientDesktopOverlay!(id, { draftsSet })) === false) {
          throw new Error('overlay save refused')
        }
        if (owned) {
          changed.forEach(([k, f]) => void (last.get(k) === f && last.delete(k)))
          void (busy.get(id) === 1 && heldRecoveryEnvs.delete(id))
          if (recoveringTexts.get(id) === left) {
            snap.forEach((e, k) => void (left.get(k) === e && left.delete(k)))
            void (!left.size && !heldRecoveryEnvs.has(id) && forgetRecoveringTexts(id))
          }
        }
      }
      const write = save()
        .catch((error) => {
          for (const [key, file] of changed) {
            if (last.get(key) === file) {
              last.delete(key)
            }
          }
          throw error
        })
        .finally(() => (pending.delete(write), busy.set(id, (busy.get(id) ?? 1) - 1)))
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
  void (recoveringTexts.has(environmentId) && flushRecovering?.())
  const stopObserver = registerFrozenOverlayPatchObserver(environmentId, (p) =>
    returnedTexts.noteGone(goneWithTexts(p))
  )
  const flushOverlay = (): Promise<boolean> => flushPureClientDesktopOverlay(environmentId)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported || frozen) {
      return
    }
    frozen = true
    setPureClientPartitionFrozen(environmentId, true)
    const hasL = recoveringTexts.get(environmentId)?.size && !heldRecoveryEnvs.has(environmentId)
    void (hasL && flushOverlay())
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
      stopFreezeWatch = onPureClientPartitionFrozenChanged(
        (e, f) => void (e === environmentId && (f ? activateLocalFreeze() : (frozen = false)))
      )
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
        clearFreezeWatch()
        void (notifyMain && syncPureClientPartitionFreeze(environmentId, false, true))
      }
    },
    close: (_returnWorkspaces) => {
      closed = true
      stopObserver()
      clearFreezeWatch()
      noteServerStreamClosed(environmentId)
    }
  }
}
