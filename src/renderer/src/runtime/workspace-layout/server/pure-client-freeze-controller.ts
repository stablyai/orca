// Main owns the freeze. Streams only decide when a missing tab means it left this window.

import { isLocalBufferWrite } from '@/store/slices/editor/buffers/editor-buffer-record'
import { linkOf } from '@/store/record-transitions/keyed-record-transitions'
import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  listFrozenPureClientEnvironments,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  registerPureClientOverlayFlush,
  sendsPureClientOverlaysAtOnce
} from './pure-client-overlay-flush'
import type { FramesStore } from './server-frames-store'
import { noteServerStreamClosed, pendingHandovers } from './stored-texts-known-here'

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

type OverlaySync = ReturnType<typeof createPureClientDesktopOverlaySync>
const savers = new Map<
  string,
  { sync: OverlaySync; flush: () => Promise<boolean>; stop: () => void }
>()
const liveStreams = new Set<string>()
const patchHooks = new Map<string, (patch: PureClientDesktopOverlayPatch) => void>()

export function createPureClientFreezeController(
  environmentId: string,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  setLive: (live: boolean) => void
  onStoreChange: (state: AppState) => void
  /** Sends at once when a frame brought or took a file, so main's copy follows the tab. */
  onFrameDrawn: (keys: readonly string[]) => void
  close: () => void
} {
  let handoverReported = false
  let filesAtLastFrame: readonly unknown[] = []
  const returnedTexts = createReturnedWorkspaceTexts(environmentId)
  const showHiddenUnsavedFiles = createTabsForHiddenUnsavedFiles(environmentId, getState)
  patchHooks.set(environmentId, (patch) => returnedTexts.noteGone(goneWithTexts(patch)))
  const setLive = (live: boolean): void => {
    const sync = savers.get(environmentId)?.sync
    if (live && !liveStreams.has(environmentId)) {
      sync?.finishDetached()
      liveStreams.add(environmentId)
      sync?.sync(getState(), true)
    } else if (!live && liveStreams.delete(environmentId)) {
      handoverReported = false
      sync?.detach()
    }
  }
  const flushOverlay = (): Promise<boolean> =>
    savers.get(environmentId)?.flush() ?? Promise.resolve(true)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  return {
    settle: (live, hasPendingHandover) => {
      setLive(live)
      if (!live || hasPendingHandover || handoverReported) {
        return
      }
      handoverReported = true
      void window.api?.session?.setPureClientFrozen?.(environmentId, true)?.catch(() => {})
    },
    setLive,
    onStoreChange: redrawRelisted,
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
    close: () => {
      setLive(false)
      patchHooks.delete(environmentId)
      noteServerStreamClosed(environmentId)
    }
  }
}

function subscribeOverlays(store: FramesStore): () => void {
  const owners = (s: AppState) =>
    new Map(
      s.openFiles.flatMap((file) =>
        file.runtimeEnvironmentId ? [[file.id, file.runtimeEnvironmentId] as const] : []
      )
    )
  let byFile = owners(store.getState())
  return store.subscribe((s, p) => {
    const files = s.openFiles !== p.openFiles && !isLocalBufferWrite(s.openFiles, p.openFiles)
    if (files) {
      byFile = owners(s)
    }
    const drafts = files || s.strandedEditorDrafts !== p.strandedEditorDrafts
    const live =
      liveStreams.size > 0 &&
      (s.browserPagesByWorkspace !== p.browserPagesByWorkspace ||
        s.remoteBrowserPageHandlesByPageId !== p.remoteBrowserPageHandlesByPageId ||
        s.browserAnnotationsByPageId !== p.browserAnnotationsByPageId ||
        s.browserTabsByWorktree !== p.browserTabsByWorktree ||
        s.groupsByWorktree !== p.groupsByWorktree ||
        s.activeGroupIdByWorktree !== p.activeGroupIdByWorktree)
    if (!drafts && !live) {
      if (s.editorDrafts === p.editorDrafts || !byFile.size) {
        return
      }
      const change = linkOf(s.editorDrafts)
      if (change && 'keys' in change && change.previous.deref() === p.editorDrafts) {
        const ids = new Set(change.keys.map((key) => byFile.get(key)))
        ids.forEach((id) => id && savers.get(id)?.sync.sync(s, sendsPureClientOverlaysAtOnce()))
        return
      }
    }
    savers.forEach(({ sync }, id) => {
      if (drafts || s.editorDrafts !== p.editorDrafts || liveStreams.has(id)) {
        sync.sync(s, sendsPureClientOverlaysAtOnce())
      }
    })
  })
}

function startSaver(id: string, getState: () => AppState, connected: () => boolean): void {
  const backend = window.api?.ssh?.onBackendConnectionChanged
  const sync = createPureClientDesktopOverlaySync(id, {
    leftTexts: backend ? pendingHandovers(id) : undefined,
    isLive: () => liveStreams.has(id),
    initialState: getState(),
    readStateForUnload: getState,
    sendPatch: (envId, patch) => {
      if (!connected()) {
        return false
      }
      patchHooks.get(envId)?.(patch)
      return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
    }
  })
  const flush = (): Promise<boolean> => sync.flush(getState())
  savers.set(id, {
    sync,
    flush,
    stop: registerPureClientOverlayFlush(flush, (environmentId) => environmentId === id)
  })
  if (liveStreams.has(id)) {
    sync.sync(getState(), true)
  }
}

export function installPureClientOverlaySavers(store: FramesStore): () => void {
  let connected = true
  let stopStore: (() => void) | undefined
  const update = (id: string, frozen: boolean): void => {
    if (frozen) {
      startSaver(id, store.getState, () => connected)
      stopStore ??= subscribeOverlays(store)
    } else {
      const saver = savers.get(id)
      savers.delete(id)
      saver?.stop()
      saver?.sync.dispose()
      if (!savers.size) {
        stopStore?.()
        stopStore = undefined
      }
    }
  }
  const stopFlag = onPureClientPartitionFrozenChanged(update)
  let reading: Set<string> | undefined
  const session = window.api?.session
  const stopIpc = session?.onPureClientFrozenChanged?.(({ environmentId, frozen }) => {
    reading?.add(environmentId)
    setPureClientPartitionFrozen(environmentId, frozen)
  })
  listFrozenPureClientEnvironments().forEach((id) => update(id, true))
  const refresh = async (replacement: boolean): Promise<void> => {
    const changed = new Set<string>()
    reading = changed
    const ids = session?.listPureClientFrozen
      ? await session.listPureClientFrozen().catch(() => undefined)
      : undefined
    if (reading !== changed) {
      return
    }
    reading = undefined
    if (ids) {
      const frozen = new Set(ids)
      for (const id of new Set([...savers.keys(), ...ids])) {
        if (!changed.has(id)) {
          setPureClientPartitionFrozen(id, frozen.has(id))
        }
      }
    }
    if (replacement) {
      savers.forEach(({ sync }) => sync.recover(store.getState()))
    }
  }
  const stopBackend = window.api?.ssh?.onBackendConnectionChanged?.((online) => {
    connected = online
    reading = undefined
    if (connected) {
      void refresh(true)
    }
  })
  void refresh(false)
  return () => {
    reading = undefined
    stopBackend?.()
    stopIpc?.()
    listFrozenPureClientEnvironments().forEach((id) => setPureClientPartitionFrozen(id, false))
    stopFlag()
    liveStreams.clear()
    patchHooks.clear()
  }
}
