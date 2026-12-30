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
import {
  createPureClientDesktopOverlaySync,
  type UnsentLeftTexts
} from './pure-client-desktop-overlay-sync'
import { trackDraftChanges } from './ended-editor-drafts'

export type PureClientOverlayUnloadEntry = {
  readonly environmentId: string
  readonly patch: PureClientDesktopOverlayPatch
}
type UnloadPatch = { patch: PureClientDesktopOverlayPatch; rollback: () => void }
type PureClientOverlayHandlers = {
  flush: () => Promise<boolean>
  takeUnloadPatch?: () => UnloadPatch | null
}
const handlersByEnvironmentId = new Map<string, PureClientOverlayHandlers>()
const extraFlushes = new Set<() => Promise<boolean>>()
const patchObserversByEnv = new Map<string, Set<(patch: PureClientDesktopOverlayPatch) => void>>()
export const activeBackendOverlaySync = new Map<
  string,
  { readonly leftTexts: UnsentLeftTexts; readonly afterBackendLoss: boolean }
>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** Register a global overlay flush callback (e.g. backend recovery texts). */
export function registerPureClientOverlayFlush(flush: () => Promise<boolean>): () => void {
  extraFlushes.add(flush)
  return () => void extraFlushes.delete(flush)
}

/** Register per-environment flush and synchronous unload-patch handlers. */
export function registerPureClientOverlayHandlers(
  id: string,
  handlers: PureClientOverlayHandlers
): () => void {
  handlersByEnvironmentId.set(id, handlers)
  return () =>
    void (handlersByEnvironmentId.get(id) === handlers && handlersByEnvironmentId.delete(id))
}

export function registerFrozenOverlayPatchObserver(
  id: string,
  obs: (patch: PureClientDesktopOverlayPatch) => void
): () => void {
  const set = patchObserversByEnv.get(id) ?? new Set()
  patchObserversByEnv.set(id, set).get(id)!.add(obs)
  return () => void (set.delete(obs) && set.size === 0 && patchObserversByEnv.delete(id))
}

/** Sends one paired server's unsent overlay changes now. */
export const flushPureClientDesktopOverlay = async (environmentId: string): Promise<boolean> =>
  (await handlersByEnvironmentId.get(environmentId)?.flush()) ?? true

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  return !(
    await Promise.all([
      ...[...handlersByEnvironmentId.values()].map((h) => h.flush()),
      ...[...extraFlushes].map((f) => f())
    ])
  ).includes(false)
}

/** Synchronously extracts unsent overlay patches for beforeunload staging, with rollback on failure. */
export function collectPureClientOverlayUnloadPatches(): {
  readonly entries: PureClientOverlayUnloadEntry[]
  readonly rollback: () => void
} {
  const [entries, rollbacks]: [PureClientOverlayUnloadEntry[], (() => void)[]] = [[], []]
  const rollback = (): void => rollbacks.forEach((rb) => rb())
  try {
    handlersByEnvironmentId.forEach((h, environmentId) => {
      const taken = h.takeUnloadPatch?.()
      if (taken) {
        entries.push({ environmentId, patch: taken.patch })
        rollbacks.push(taken.rollback)
      }
    })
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
  type Entry = {
    sync: ReturnType<typeof createPureClientDesktopOverlaySync>
    unregister: () => void
  }
  type PendingChanges = { ended: Set<string>; started: Set<string> }
  const entries = new Map<string, Entry>()
  const pending = new Map<string, PendingChanges | null>()
  let [coldBaseline, prevState]: [AppState | null, AppState | null] = [null, null]
  let prevFileById = new Map<string, OpenFile>()
  const indexOpenFiles = (state: AppState, add?: (id: string | null | undefined) => void): void => {
    const nextFiles = new Map<string, OpenFile>()
    for (const file of state.openFiles) {
      nextFiles.set(file.id, file)
      const prev = prevFileById.get(file.id)
      prevFileById.delete(file.id)
      if (add && prev !== file) {
        add(file.runtimeEnvironmentId)
        add(prev?.runtimeEnvironmentId)
      }
    }
    if (add) {
      prevFileById.forEach((prev) => add(prev.runtimeEnvironmentId))
    }
    prevFileById = nextFiles
  }
  const collectAffected = (state: AppState, active: ReadonlyMap<string, unknown>): Set<string> => {
    const affected = new Set<string>()
    const add = (id: string | null | undefined): void =>
      void (id && active.has(id) && affected.add(id))
    if (state.openFiles !== prevState!.openFiles) {
      indexOpenFiles(state, add)
    }
    const [prevDrafts, nextDrafts] = [prevState!.editorDrafts, state.editorDrafts]
    if (nextDrafts !== prevDrafts) {
      for (const id in nextDrafts) {
        if (prevDrafts[id] !== nextDrafts[id]) {
          add(prevFileById.get(id)?.runtimeEnvironmentId)
        }
      }
      for (const id in prevDrafts) {
        if (!(id in nextDrafts)) {
          add(prevFileById.get(id)?.runtimeEnvironmentId)
        }
      }
    }
    if (nonDraftChanged(prevState!, state)) {
      active.forEach((_, id) => affected.add(id))
    }
    prevState = state
    return affected
  }
  const noteCold = (state: AppState): void => {
    if (pending.size === 0 || !(state.startupSessionHydrated || state.workspaceSessionReady)) {
      return
    }
    if (!coldBaseline) {
      coldBaseline = prevState = state
      return indexOpenFiles(state)
    }
    if (!prevState || !watchedChanged(prevState, state)) {
      return
    }
    const prev = prevState
    for (const envId of collectAffected(state, pending)) {
      const info = pending.get(envId) ?? { ended: new Set(), started: new Set() }
      pending.set(envId, info)
      trackDraftChanges(prev.openFiles, prev.editorDrafts, state, envId, info.ended, info.started)
    }
  }
  const get = store.getState
  const ensureEntry = (
    envId: string,
    state: AppState,
    forceInitial: boolean,
    cold?: { baseline: AppState | null; changes: PendingChanges | null }
  ): void => {
    if (entries.has(envId)) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      pending.set(envId, pending.get(envId) ?? null)
      return noteCold(state)
    }
    pending.delete(envId)
    const coldStart = isColdStartFrozenPureClientEnv(envId)
    const backend = activeBackendOverlaySync.get(envId)
    const sync = createPureClientDesktopOverlaySync(envId, {
      ...(coldStart ? { initialState: cold?.baseline ?? state } : {}),
      ...(cold?.changes ? { initialDraftChanges: cold.changes } : {}),
      ...(backend ? { leftTexts: backend.leftTexts, afterBackendLoss: backend.afterBackendLoss } : {}),
      readState: get,
      sendPatch: (id, patch) => {
        patchObserversByEnv.get(id)?.forEach((obs) => obs(patch))
        return window.api?.session?.savePureClientDesktopOverlay?.(id, patch)
      }
    })
    entries.set(envId, {
      sync,
      unregister: registerPureClientOverlayHandlers(envId, {
        flush: () => sync.flush(get()),
        takeUnloadPatch: () => sync.takeUnloadPatch(get())
      })
    })
    if (entries.size === 1 && prevState !== state) {
      prevState = state
      indexOpenFiles(state)
    }
    if (!coldStart || cold?.changes) {
      sync.sync(state, !coldStart && forceInitial)
    }
  }
  const removeEntry = (envId: string): void => {
    pending.delete(envId)
    coldBaseline = pending.size === 0 ? null : coldBaseline
    const entry = entries.get(envId)
    if (entry) {
      entries.delete(envId)
      entry.unregister()
      entry.sync.dispose()
    }
    if (entries.size === 0 && pending.size === 0) {
      prevState = null
      prevFileById.clear()
    }
  }
  const unsubIpc =
    typeof window === 'undefined'
      ? undefined
      : window.api?.session?.onPureClientFrozenChanged?.((e) =>
          setPureClientPartitionFrozen(e.environmentId, e.frozen)
        )
  listFrozenPureClientEnvs().forEach((id) => ensureEntry(id, get(), false))
  const unsubFrozen = onPureClientPartitionFrozenChanged((id, frozen) =>
    frozen ? ensureEntry(id, get(), true) : removeEntry(id)
  )
  const unsubStore = store.subscribe((state) => {
    if (entries.size === 0 && pending.size === 0) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      return noteCold(state)
    }
    if (pending.size > 0) {
      noteCold(state)
      const [baseline, batch] = [coldBaseline, [...pending]]
      coldBaseline = null
      pending.clear()
      batch.forEach(([id, changes]) => ensureEntry(id, state, false, { baseline, changes }))
      if (batch.length === entries.size) {
        return
      }
    }
    const affected =
      prevState && watchedChanged(prevState, state) ? collectAffected(state, entries) : null
    if (affected && affected.size > 0) {
      const atOnce = sendsPureClientOverlaysAtOnce()
      affected.forEach((id) => entries.get(id)?.sync.sync(state, atOnce))
    }
  })
  return () => {
    unsubIpc?.()
    unsubFrozen()
    unsubStore()
    entries.forEach(
      ({ sync }, id) => sync.hasUnconfirmedChanges() && setPureClientPartitionFrozen(id, true)
    )
    pending.forEach((info, id) => info && setPureClientPartitionFrozen(id, true))
    ;[...pending.keys(), ...entries.keys()].forEach(removeEntry)
  }
}
