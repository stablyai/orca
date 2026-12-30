import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import {
  isColdStartFrozenPureClientEnv,
  listFrozenPureClientEnvs,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'

export type PureClientOverlayUnloadEntry = {
  readonly environmentId: string
  readonly patch: PureClientDesktopOverlayPatch
}
type PureClientOverlayHandlers = {
  readonly flush: () => Promise<boolean>
  readonly takeUnloadPatch?: () => {
    patch: PureClientDesktopOverlayPatch
    rollback: () => void
  } | null
}
const handlersByEnvironmentId = new Map<string, PureClientOverlayHandlers>()
const patchObserversByEnv = new Map<string, Set<(patch: PureClientDesktopOverlayPatch) => void>>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** Register per-environment flush and synchronous unload-patch handlers. */
export function registerPureClientOverlayHandlers(
  environmentId: string,
  handlers: PureClientOverlayHandlers
): () => void {
  handlersByEnvironmentId.set(environmentId, handlers)
  return () => {
    if (handlersByEnvironmentId.get(environmentId) === handlers) {
      handlersByEnvironmentId.delete(environmentId)
    }
  }
}

export function registerFrozenOverlayPatchObserver(
  environmentId: string,
  observer: (patch: PureClientDesktopOverlayPatch) => void
): () => void {
  const observers = patchObserversByEnv.get(environmentId) ?? new Set()
  patchObserversByEnv.set(environmentId, observers).get(environmentId)!.add(observer)
  return () => {
    observers.delete(observer)
    if (observers.size === 0) {
      patchObserversByEnv.delete(environmentId)
    }
  }
}

/** Sends one paired server's unsent overlay changes now. */
export const flushPureClientDesktopOverlay = async (environmentId: string): Promise<boolean> =>
  (await handlersByEnvironmentId.get(environmentId)?.flush()) ?? true

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  return !(await Promise.all([...handlersByEnvironmentId.values()].map((h) => h.flush()))).includes(
    false
  )
}

/** Synchronously extracts unsent overlay patches for beforeunload staging, with rollback on failure. */
export function collectPureClientOverlayUnloadPatches(): {
  readonly entries: PureClientOverlayUnloadEntry[]
  readonly rollback: () => void
} {
  const entries: PureClientOverlayUnloadEntry[] = []
  const rollbacks: (() => void)[] = []
  const rollback = (): void => rollbacks.forEach((rb) => rb())
  try {
    for (const [environmentId, handlers] of handlersByEnvironmentId) {
      const taken = handlers.takeUnloadPatch?.()
      if (taken) {
        entries.push({ environmentId, patch: taken.patch })
        rollbacks.push(taken.rollback)
      }
    }
  } catch (error) {
    rollback()
    throw error
  }
  return { entries, rollback }
}

/** Texts typed soon after such a flush must not wait either. */
export const sendsPureClientOverlaysAtOnce = (): boolean => performance.now() < sendAtOnceUntil

const nonDraftChanged = (a: AppState, b: AppState): boolean =>
  a.strandedEditorDrafts !== b.strandedEditorDrafts ||
  a.browserPagesByWorkspace !== b.browserPagesByWorkspace ||
  a.remoteBrowserPageHandlesByPageId !== b.remoteBrowserPageHandlesByPageId ||
  a.browserAnnotationsByPageId !== b.browserAnnotationsByPageId ||
  a.browserTabsByWorktree !== b.browserTabsByWorktree ||
  a.groupsByWorktree !== b.groupsByWorktree ||
  a.activeGroupIdByWorktree !== b.activeGroupIdByWorktree
const watchedChanged = (a: AppState, b: AppState): boolean =>
  a.openFiles !== b.openFiles || a.editorDrafts !== b.editorDrafts || nonDraftChanged(a, b)

/** Window-wide owner of desktop overlay syncs for every frozen pure-client paired server. */
export function installFrozenPureClientOverlayOwner(store: {
  subscribe: (listener: (state: AppState) => void) => () => void
  getState: () => AppState
}): () => void {
  const entries = new Map<
    string,
    { sync: ReturnType<typeof createPureClientDesktopOverlaySync>; unregister: () => void }
  >()
  const pendingEnvs = new Set<string>()
  const coldSnapshots: AppState[] = []
  let prevState: AppState | null = null
  let prevFileById = new Map<string, OpenFile>()
  const addFrozen = (out: Set<string>, envId: string | null | undefined): void => {
    if (envId && entries.has(envId)) {
      out.add(envId)
    }
  }
  const noteCold = (state: AppState): void => {
    if (
      (state.startupSessionHydrated || state.workspaceSessionReady) &&
      (coldSnapshots.length === 0 || watchedChanged(coldSnapshots.at(-1)!, state))
    ) {
      coldSnapshots.push(state)
    }
  }
  const indexOpenFiles = (state: AppState, affected?: Set<string>): void => {
    const nextFiles = new Map<string, OpenFile>()
    for (const file of state.openFiles) {
      nextFiles.set(file.id, file)
      const prev = prevFileById.get(file.id)
      prevFileById.delete(file.id)
      if (affected && prev !== file) {
        addFrozen(affected, file.runtimeEnvironmentId)
        addFrozen(affected, prev?.runtimeEnvironmentId)
      }
    }
    if (affected) {
      prevFileById.forEach((prev) => addFrozen(affected, prev.runtimeEnvironmentId))
    }
    prevFileById = nextFiles
  }
  const ensureEntry = (
    envId: string,
    state: AppState,
    forceInitial: boolean,
    snapshots?: readonly AppState[]
  ): void => {
    if (entries.has(envId)) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      pendingEnvs.add(envId)
      return noteCold(state)
    }
    pendingEnvs.delete(envId)
    const coldStart = isColdStartFrozenPureClientEnv(envId)
    const [baseline, ...rest] = snapshots ?? []
    const sync = createPureClientDesktopOverlaySync(envId, {
      ...(coldStart ? { initialState: baseline ?? state } : {}),
      readState: store.getState,
      sendPatch: (id, patch) => {
        patchObserversByEnv.get(id)?.forEach((obs) => obs(patch))
        return window.api?.session?.savePureClientDesktopOverlay?.(id, patch)
      }
    })
    const unregister = registerPureClientOverlayHandlers(envId, {
      flush: () => sync.flush(store.getState()),
      takeUnloadPatch: () => sync.takeUnloadPatch(store.getState())
    })
    entries.set(envId, { sync, unregister })
    if (entries.size === 1) {
      prevState = state
      indexOpenFiles(state)
    }
    const replays = !coldStart
      ? [state]
      : baseline
        ? [...rest, ...(watchedChanged(rest.at(-1) ?? baseline, state) ? [state] : [])]
        : []
    replays.forEach((s) => sync.sync(s, !coldStart && forceInitial))
  }
  const removeEntry = (envId: string): void => {
    pendingEnvs.delete(envId)
    const entry = entries.get(envId)
    if (!entry) {
      return
    }
    entries.delete(envId)
    entry.unregister()
    entry.sync.dispose()
    if (entries.size === 0) {
      prevState = null
      prevFileById.clear()
    }
  }

  const unsubIpc =
    typeof window !== 'undefined'
      ? window.api?.session?.onPureClientFrozenChanged?.(({ environmentId, frozen }) =>
          setPureClientPartitionFrozen(environmentId, frozen)
        )
      : undefined
  listFrozenPureClientEnvs().forEach((envId) => ensureEntry(envId, store.getState(), false))
  const unsubFrozen = onPureClientPartitionFrozenChanged((envId, frozen) =>
    frozen ? ensureEntry(envId, store.getState(), true) : removeEntry(envId)
  )
  const unsubStore = store.subscribe((state) => {
    if (entries.size === 0 && pendingEnvs.size === 0) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      if (pendingEnvs.size > 0) {
        noteCold(state)
      }
      return
    }
    if (pendingEnvs.size > 0) {
      const [snapshots, admitted] = [coldSnapshots.splice(0), pendingEnvs.size]
      ;[...pendingEnvs].forEach((envId) => ensureEntry(envId, state, false, snapshots))
      if (admitted === entries.size) {
        prevState = state
        return indexOpenFiles(state)
      }
    }
    if (!prevState || !watchedChanged(prevState, state)) {
      return
    }
    const affected = new Set<string>()
    if (state.openFiles !== prevState.openFiles) {
      indexOpenFiles(state, affected)
    }
    if (state.editorDrafts !== prevState.editorDrafts) {
      for (const id in state.editorDrafts) {
        if (prevState.editorDrafts[id] !== state.editorDrafts[id]) {
          addFrozen(affected, prevFileById.get(id)?.runtimeEnvironmentId)
        }
      }
      for (const id in prevState.editorDrafts) {
        if (!(id in state.editorDrafts)) {
          addFrozen(affected, prevFileById.get(id)?.runtimeEnvironmentId)
        }
      }
    }
    if (nonDraftChanged(prevState, state)) {
      entries.forEach((_, id) => affected.add(id))
    }
    prevState = state
    if (affected.size > 0) {
      const atOnce = sendsPureClientOverlaysAtOnce()
      affected.forEach((envId) => entries.get(envId)?.sync.sync(state, atOnce))
    }
  })

  return () => {
    unsubIpc?.()
    unsubFrozen()
    unsubStore()
    pendingEnvs.clear()
    coldSnapshots.length = 0
    ;[...entries.keys()].forEach(removeEntry)
  }
}
