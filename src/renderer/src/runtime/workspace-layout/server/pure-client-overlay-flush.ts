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
type PureClientOverlayHandlers = {
  flush: () => Promise<boolean>
  takeUnloadPatch?: () => { patch: PureClientDesktopOverlayPatch; rollback: () => void } | null
}
type Carried = [ended: Set<string>, removals: Set<string>]
const handlersByEnvironmentId = new Map<string, PureClientOverlayHandlers>()
const patchObserversByEnv = new Map<string, Set<(patch: PureClientDesktopOverlayPatch) => void>>()
export const activeBackendOverlaySync = new Map<
  string,
  { readonly leftTexts: UnsentLeftTexts; readonly afterBackendLoss: boolean }
>()
const carriedByEnv = new Map<string, Carried>()
let unsubCarried: (() => void) | null = null
const clearCarried = (id: string): void =>
  void (carriedByEnv.delete(id) && !carriedByEnv.size && (unsubCarried?.(), (unsubCarried = null)))
const saveCarried = (id: string, ended: Iterable<string>, removals: Iterable<string>): void => {
  const [e, r] = carriedByEnv.get(id) ?? [new Set(), new Set()]
  ;[...ended].forEach((k) => e.add(k))
  ;[...removals].forEach((k) => r.add(k))
  if (e.size || r.size) {
    carriedByEnv.set(id, [e, r])
    unsubCarried ??= onPureClientPartitionFrozenChanged((k, f) => !f && clearCarried(k))
  }
}
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

export const registerPureClientOverlayHandlers = (
  id: string,
  h: PureClientOverlayHandlers
): (() => void) => (
  handlersByEnvironmentId.set(id, h),
  () => void (handlersByEnvironmentId.get(id) === h && handlersByEnvironmentId.delete(id))
)
export const registerFrozenOverlayPatchObserver = (
  id: string,
  obs: (p: PureClientDesktopOverlayPatch) => void
): (() => void) => {
  const set = patchObserversByEnv.get(id) ?? new Set()
  patchObserversByEnv.set(id, set).get(id)!.add(obs)
  return () => void (set.delete(obs) && !set.size && patchObserversByEnv.delete(id))
}
export const flushPureClientDesktopOverlay = async (id: string): Promise<boolean> =>
  (await handlersByEnvironmentId.get(id)?.flush()) ?? true
export const flushPureClientDesktopOverlays = async (): Promise<boolean> => (
  (sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS),
  !(await Promise.all([...handlersByEnvironmentId.values()].map((h) => h.flush()))).includes(false)
)
export function collectPureClientOverlayUnloadPatches(): {
  readonly entries: PureClientOverlayUnloadEntry[]
  readonly rollback: () => void
} {
  const [entries, rollbacks]: [PureClientOverlayUnloadEntry[], (() => void)[]] = [[], []]
  const rollback = (): void => rollbacks.forEach((rb) => rb())
  try {
    handlersByEnvironmentId.forEach((h, environmentId) => {
      const t = h.takeUnloadPatch?.()
      void (t && (entries.push({ environmentId, patch: t.patch }), rollbacks.push(t.rollback)))
    })
  } catch (error) {
    rollback()
    throw error
  }
  return { entries, rollback }
}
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
  type PendingChanges = { ended: Set<string>; started: Set<string>; removals: Set<string> }
  const entries = new Map<
    string,
    { sync: ReturnType<typeof createPureClientDesktopOverlaySync>; unregister: () => void }
  >()
  const pending = new Map<string, PendingChanges | null>()
  const merge = (b: PendingChanges | null | undefined, c?: Carried): PendingChanges | null => {
    const o: PendingChanges | null = c
      ? (b ?? { ended: new Set(), started: new Set(), removals: new Set() })
      : (b ?? null)
    void (c && o && (c[0].forEach((k) => o.ended.add(k)), c[1].forEach((k) => o.removals.add(k))))
    return o
  }
  let [coldBaseline, prevState]: [AppState | null, AppState | null] = [null, null]
  let prevFileById = new Map<string, OpenFile>()
  const indexOpenFiles = (state: AppState, add?: (id: string | null | undefined) => void): void => {
    const next = new Map<string, OpenFile>()
    for (const f of state.openFiles) {
      next.set(f.id, f)
      const p = prevFileById.get(f.id)
      prevFileById.delete(f.id)
      void (add && p !== f && (add(f.runtimeEnvironmentId), add(p?.runtimeEnvironmentId)))
    }
    void (add && prevFileById.forEach((p) => add(p.runtimeEnvironmentId)))
    prevFileById = next
  }
  const collectAffected = (state: AppState, active: ReadonlyMap<string, unknown>): Set<string> => {
    const affected = new Set<string>()
    const add = (id: string | null | undefined): void =>
      void (id && active.has(id) && affected.add(id))
    void (state.openFiles !== prevState!.openFiles && indexOpenFiles(state, add))
    const [p, n] = [prevState!.editorDrafts, state.editorDrafts]
    if (n !== p) {
      for (const id in n) {
        void (p[id] !== n[id] && add(prevFileById.get(id)?.runtimeEnvironmentId))
      }
      for (const id in p) {
        void (!(id in n) && add(prevFileById.get(id)?.runtimeEnvironmentId))
      }
    }
    void (nonDraftChanged(prevState!, state) && active.forEach((_, id) => affected.add(id)))
    prevState = state
    return affected
  }
  const noteCold = (state: AppState): void => {
    if (!pending.size || !(state.startupSessionHydrated || state.workspaceSessionReady)) {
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
      const info = pending.get(envId) ?? {
        ended: new Set(),
        started: new Set(),
        removals: new Set()
      }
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
    const carried = carriedByEnv.get(envId)
    void (carried && clearCarried(envId))
    if (!shouldPersistWorkspaceSession(state)) {
      pending.set(envId, merge(pending.get(envId), carried))
      return noteCold(state)
    }
    pending.delete(envId)
    const changes = merge(cold?.changes, carried)
    const coldStart = isColdStartFrozenPureClientEnv(envId)
    const backend = activeBackendOverlaySync.get(envId)
    const sync = createPureClientDesktopOverlaySync(envId, {
      ...(coldStart ? { initialState: cold?.baseline ?? state } : {}),
      ...(changes ? { initialDraftChanges: changes } : {}),
      ...(backend
        ? { leftTexts: backend.leftTexts, afterBackendLoss: backend.afterBackendLoss }
        : {}),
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
    void (entries.size === 1 && prevState !== state && ((prevState = state), indexOpenFiles(state)))
    void ((!coldStart || changes) && sync.sync(state, !coldStart && forceInitial))
  }
  const removeEntry = (envId: string, keepCarried = false): void => {
    void (!keepCarried && clearCarried(envId))
    pending.delete(envId)
    coldBaseline = pending.size ? coldBaseline : null
    const e = entries.get(envId)
    void (e && (entries.delete(envId), e.unregister(), e.sync.dispose()))
    void (!entries.size && !pending.size && ((prevState = null), prevFileById.clear()))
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
    if (!entries.size && !pending.size) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      return noteCold(state)
    }
    if (pending.size) {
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
    void (
      affected?.size &&
      affected.forEach((id) => entries.get(id)?.sync.sync(state, sendsPureClientOverlaysAtOnce()))
    )
  })
  return () => {
    unsubIpc?.()
    unsubFrozen()
    unsubStore()
    entries.forEach(({ sync }, id) => {
      const d = sync.pendingDiscards()
      void (d && saveCarried(id, d[0], d[1]))
      void (sync.hasUnconfirmedChanges() && setPureClientPartitionFrozen(id, true))
    })
    pending.forEach((info, id) => {
      if (info) {
        const ended = [...info.ended].filter((k) => !info.started.has(k))
        saveCarried(id, ended, info.removals)
        setPureClientPartitionFrozen(id, true)
      }
    })
    ;[...pending.keys(), ...entries.keys()].forEach((id) => removeEntry(id, true))
  }
}
