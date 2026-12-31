// Freezes a pure-client server's stored partition and sends its desktop overlay while this window draws it.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDraft,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  listFrozenPureClientEnvironments,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { sameValues } from './server-layout-frame-routing-inputs'
import { recoveringTexts } from './server-layout-stream-policy'
import { redrawRelistedWorkspaces } from './relisted-server-workspaces'
import { createReturnedWorkspaceTexts } from './returned-workspace-texts'
import { createTabsForHiddenUnsavedFiles } from './unsaved-files-without-tab'
import { heldDraftEntries } from './held-draft-entries'
import {
  createPureClientDesktopOverlaySync,
  DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS,
  type UnsentLeftTexts
} from './pure-client-desktop-overlay-sync'
import {
  registerPureClientOverlayFlush,
  sendsPureClientOverlaysAtOnce
} from './pure-client-overlay-flush'
import type { FramesStore } from './server-frames-store'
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
let pause: ReturnType<typeof setTimeout> | undefined
let flushRecovering: (() => Promise<boolean>) | undefined = () => Promise.resolve(true)

export function scheduleRecoveringTexts(): void {
  if (recoveringTexts.size && flushRecovering) {
    clearTimeout(pause)
    pause = setTimeout(() => void flushRecovering?.(), DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS)
  }
}

export function onOverlayBackendConnection(connected: boolean, getState: () => AppState): void {
  if (!connected) {
    active.forEach((left, id) => recoveringTexts.set(id, left))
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
      const save = async () => {
        if ((await window.api.session.savePureClientDesktopOverlay!(id, { draftsSet })) !== true) {
          throw new Error('Server refused desktop edits')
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
        .finally(() => pending.delete(write))
      pending.add(write)
    }
    return (await Promise.allSettled(pending)).every((result) => result.status === 'fulfilled')
  }
  void flushRecovering()
}

registerPureClientOverlayFlush(() => flushRecovering?.() ?? Promise.resolve(false))

type OverlaySync = ReturnType<typeof createPureClientDesktopOverlaySync>
const savers = new Map<
  string,
  { sync: OverlaySync; flush: () => Promise<boolean>; stop: () => void }
>()
const liveStreams = new Set<string>()
const patchHooks = new Map<string, (patch: PureClientDesktopOverlayPatch) => void>()
let appStore: FramesStore | null = null
let stopStore: (() => void) | null = null

export function createPureClientFreezeController(
  environmentId: string,
  getState: () => AppState
): {
  settle: (live: boolean, hasPendingHandover: boolean) => void
  setLive: (live: boolean) => void
  onStoreChange: (state: AppState, live: boolean) => void
  /** Sends at once when a frame brought or took a file, so main's copy follows the tab. */
  onFrameDrawn: (keys: readonly string[]) => void
  close: (returnWorkspaces: boolean) => void
} {
  let handoverReported = false
  let closed = false
  let filesAtLastFrame: readonly unknown[] = []
  const returnedTexts = createReturnedWorkspaceTexts(environmentId)
  const showHiddenUnsavedFiles = createTabsForHiddenUnsavedFiles(environmentId, getState)
  patchHooks.set(environmentId, (patch) => returnedTexts.noteGone(goneWithTexts(patch)))
  const setLive = (live: boolean): void => {
    if (live && !liveStreams.has(environmentId)) {
      liveStreams.add(environmentId)
      savers.get(environmentId)?.sync.sync(getState(), true)
    } else if (!live) {
      liveStreams.delete(environmentId)
    }
  }
  const flushOverlay = (): Promise<boolean> =>
    savers.get(environmentId)?.flush() ?? Promise.resolve(true)
  const redrawRelisted = redrawRelistedWorkspaces(environmentId, flushOverlay)
  const activateLocalFreeze = (): void => {
    if (closed || !handoverReported) {
      return
    }
    setPureClientPartitionFrozen(environmentId, true)
    if (!appStore) {
      startSaver(environmentId, getState)
    }
  }
  return {
    settle: (live, hasPendingHandover) => {
      setLive(live)
      if (!live || hasPendingHandover || handoverReported) {
        return
      }
      handoverReported = true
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
    setLive,
    onStoreChange: (state, live) => {
      redrawRelisted(state)
      if (!appStore && live) {
        savers.get(environmentId)?.sync.sync(state, sendsPureClientOverlaysAtOnce())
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
    close: (returnWorkspaces) => {
      closed = true
      liveStreams.delete(environmentId)
      patchHooks.delete(environmentId)
      if (!appStore) {
        stopSaver(environmentId, !returnWorkspaces ? getState() : undefined)
        setPureClientPartitionFrozen(environmentId, false)
      }
      noteServerStreamClosed(environmentId)
    }
  }
}

function syncOverlaySubscription(): void {
  if (!appStore || savers.size === 0) {
    stopStore?.()
    stopStore = null
  } else if (!stopStore) {
    let p = appStore.getState()
    stopStore = appStore.subscribe((s) => {
      const drafts =
        s.openFiles !== p.openFiles ||
        s.editorDrafts !== p.editorDrafts ||
        s.strandedEditorDrafts !== p.strandedEditorDrafts
      const live =
        liveStreams.size > 0 &&
        (s.browserPagesByWorkspace !== p.browserPagesByWorkspace ||
          s.remoteBrowserPageHandlesByPageId !== p.remoteBrowserPageHandlesByPageId ||
          s.browserAnnotationsByPageId !== p.browserAnnotationsByPageId ||
          s.browserTabsByWorktree !== p.browserTabsByWorktree ||
          s.groupsByWorktree !== p.groupsByWorktree ||
          s.activeGroupIdByWorktree !== p.activeGroupIdByWorktree)
      p = s
      if (drafts || live) {
        savers.forEach(({ sync }, id) => {
          if (drafts || liveStreams.has(id)) {
            sync.sync(s, sendsPureClientOverlaysAtOnce())
          }
        })
      }
    })
  }
}

function startSaver(id: string, getState: () => AppState): void {
  if (savers.has(id)) {
    return
  }
  const liveAtStart = !appStore || liveStreams.has(id)
  const recovery = recoveringTexts.get(id)
  const backend = typeof window !== 'undefined' && window.api?.ssh?.onBackendConnectionChanged
  const leftTexts = backend ? (recovery ?? new Map()) : undefined
  if (recovery) {
    void flushRecovering?.()
  }
  if (leftTexts) {
    active.set(id, leftTexts)
    recoveringTexts.delete(id)
  }
  const sync = createPureClientDesktopOverlaySync(id, {
    leftTexts,
    afterBackendLoss: Boolean(recovery),
    isLive: () => !appStore || liveStreams.has(id),
    initialState: liveAtStart ? undefined : getState(),
    readStateForUnload: getState,
    sendPatch: (envId, patch) => {
      patchHooks.get(envId)?.(patch)
      return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
    }
  })
  const flush = (): Promise<boolean> => sync.flush(getState())
  savers.set(id, { sync, flush, stop: registerPureClientOverlayFlush(flush) })
  syncOverlaySubscription()
  if (liveAtStart) {
    sync.sync(getState(), true)
  }
}

function stopSaver(id: string, flushState?: AppState): void {
  const saver = savers.get(id)
  if (saver) {
    savers.delete(id)
    active.delete(id)
    saver.stop()
    saver.sync.dispose(flushState)
    syncOverlaySubscription()
  }
}

export function installPureClientOverlaySavers(store: FramesStore): () => void {
  appStore = store
  const stopFlag = onPureClientPartitionFrozenChanged((id, frozen) =>
    frozen ? startSaver(id, store.getState) : stopSaver(id)
  )
  const stopIpc = window.api?.session?.onPureClientFrozenChanged?.((e) =>
    setPureClientPartitionFrozen(e.environmentId, e.frozen)
  )
  listFrozenPureClientEnvironments().forEach((id) => startSaver(id, store.getState))
  return () => {
    stopIpc?.()
    listFrozenPureClientEnvironments().forEach((id) => setPureClientPartitionFrozen(id, false))
    stopFlag()
    liveStreams.clear()
    patchHooks.clear()
    appStore = appStore === store ? null : appStore
  }
}
