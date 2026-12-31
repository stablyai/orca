import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { PureClientDesktopOverlayPatch as Patch } from '#shared/workspace-session/pure-client-desktop-overlay'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import {
  frameDrawnServerWorkspaceIds,
  isColdStartFrozenPureClientEnv,
  listFrozenPureClientEnvs,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import {
  createPureClientDesktopOverlaySync,
  type UnsentLeftTexts
} from './pure-client-desktop-overlay-sync'
import { trackDraftChanges } from './ended-editor-drafts'

export type PureClientOverlayUnloadEntry = { readonly environmentId: string; readonly patch: Patch }
type U = { patch: Patch; rollback: () => void }
type H = { flush: () => Promise<boolean>; takeUnloadPatch?: () => U | null }
type S = Set<string>
type Pending = [S, S, S]
type Sl = [OpenFile[], AppState['strandedEditorDrafts'], AppState['browserPagesByWorkspace']]
type M = Record<string, unknown> | undefined
type B = { readonly leftTexts: UnsentLeftTexts; readonly afterBackendLoss: boolean }
const sl0 = (): Sl => [[], {}, {}]
const handlersByEnvironmentId = new Map<string, H>()
const patchObserversByEnv = new Map<string, Set<(p: Patch) => void>>()
export const activeBackendOverlaySync = new Map<string, B>()
const carriedByEnv = new Map<string, [S, S]>()
let unsubCarried: (() => void) | null = null
const onF = onPureClientPartitionFrozenChanged
const clearCarried = (id: string) =>
  void (carriedByEnv.delete(id) && !carriedByEnv.size && (unsubCarried?.(), (unsubCarried = null)))
const saveCarried = (id: string, ended: S | string[], rem: S) => {
  const [e, r] = carriedByEnv.get(id) ?? [new Set(), new Set()]
  ended.forEach((k) => e.add(k))
  rem.forEach((k) => r.add(k))
  if (e.size || r.size) {
    carriedByEnv.set(id, [e, r])
    unsubCarried ??= onF((k, f) => !f && clearCarried(k))
  }
}
let sendAtOnceUntil = 0

export const registerPureClientOverlayHandlers = (id: string, h: H): (() => void) => (
  handlersByEnvironmentId.set(id, h),
  () => void (handlersByEnvironmentId.get(id) === h && handlersByEnvironmentId.delete(id))
)
export const registerFrozenOverlayPatchObserver = (id: string, obs: (p: Patch) => void) => {
  const s = patchObserversByEnv.get(id) ?? patchObserversByEnv.set(id, new Set()).get(id)!
  return (s.add(obs), () => void (s.delete(obs) && !s.size && patchObserversByEnv.delete(id)))
}
export const flushPureClientDesktopOverlay = async (id: string) =>
  (await handlersByEnvironmentId.get(id)?.flush()) ?? true
export const flushPureClientDesktopOverlays = async (): Promise<boolean> => (
  (sendAtOnceUntil = performance.now() + 15_000),
  !(await Promise.all([...handlersByEnvironmentId.values()].map((h) => h.flush()))).includes(false)
)
export function collectPureClientOverlayUnloadPatches() {
  const [entries, rbs]: [PureClientOverlayUnloadEntry[], (() => void)[]] = [[], []]
  const rollback = () => rbs.forEach((rb) => rb())
  try {
    handlersByEnvironmentId.forEach((h, environmentId) => {
      const t = h.takeUnloadPatch?.()
      void (t && (entries.push({ environmentId, patch: t.patch }), rbs.push(t.rollback)))
    })
  } catch (e) {
    rollback()
    throw e
  }
  return { entries, rollback }
}
export const sendsPureClientOverlaysAtOnce = (): boolean => performance.now() < sendAtOnceUntil

const watchedChanged = (a: AppState, b: AppState) =>
  a.openFiles !== b.openFiles ||
  a.editorDrafts !== b.editorDrafts ||
  a.strandedEditorDrafts !== b.strandedEditorDrafts ||
  a.browserPagesByWorkspace !== b.browserPagesByWorkspace ||
  a.remoteBrowserPageHandlesByPageId !== b.remoteBrowserPageHandlesByPageId ||
  a.browserAnnotationsByPageId !== b.browserAnnotationsByPageId ||
  a.browserTabsByWorktree !== b.browserTabsByWorktree ||
  a.groupsByWorktree !== b.groupsByWorktree ||
  a.activeGroupIdByWorktree !== b.activeGroupIdByWorktree
const diffKeys = (a: M, b: M, fn: (k: string) => void) =>
  void (
    a !== b &&
    (b && Object.keys(b).forEach((k) => void (a?.[k] !== b[k] && fn(k))),
    a && Object.keys(a).forEach((k) => void ((!b || !(k in b)) && fn(k))))
  )

type Store = { subscribe: (l: (s: AppState) => void) => () => void; getState: () => AppState }
type Cold = [AppState | null, Pending | null, Sl?]
/** Window-wide owner of desktop overlay syncs for every frozen pure-client paired server. */
export function installFrozenPureClientOverlayOwner(store: Store): () => void {
  type Sync = ReturnType<typeof createPureClientDesktopOverlaySync>
  const entries = new Map<string, [Sync, () => void]>()
  const pending = new Map<string, Pending | null>()
  const merge = (b: Pending | null | undefined, c?: [S, S]): Pending | null => {
    const o: Pending | null = c ? (b ?? [new Set(), new Set(), new Set()]) : (b ?? null)
    return (c && o && (c[0].forEach((k) => o[0].add(k)), c[1].forEach((k) => o[2].add(k))), o)
  }
  let [coldBaseline, prevState]: [AppState | null, AppState | null] = [null, null]
  let [prevFileById, prevWtEnv] = [new Map<string, OpenFile>(), new Map<string, string>()]
  const pageWtById = new Map<string, string>()
  const indexFiles = (s: AppState, add?: (id?: string | null) => void) => {
    const [next, nextWt] = [new Map<string, OpenFile>(), new Map<string, string>()]
    for (const f of s.openFiles) {
      next.set(f.id, f)
      void (f.runtimeEnvironmentId && nextWt.set(f.worktreeId, f.runtimeEnvironmentId))
      const p = prevFileById.get(f.id)
      prevFileById.delete(f.id)
      void (add && p !== f && (add(f.runtimeEnvironmentId), add(p?.runtimeEnvironmentId)))
    }
    void (add && prevFileById.forEach((p) => add(p.runtimeEnvironmentId)))
    ;[prevFileById, prevWtEnv] = [next, nextWt]
    if (!add) {
      void ((prevState = s), pageWtById.clear())
      const bp = s.browserPagesByWorkspace
      Object.values(bp)
        .flat()
        .forEach((p) => pageWtById.set(p.id, p.worktreeId))
    }
  }
  const wtEnv = (s: AppState, wt: string) =>
    s.repos ? mirroredRuntimeEnvironmentIdForWorkspace(s, wt) : null
  const partitionCold = (b: AppState, cold: ReadonlySet<string>) => {
    const out = new Map<string, Sl>()
    const at = (id: string | null | undefined, fn: (o: Sl) => void) =>
      void (id && cold.has(id) && fn(out.get(id) ?? out.set(id, sl0()).get(id)!))
    if (cold.size) {
      const fs = b.openFiles === prevState?.openFiles ? prevFileById.values() : b.openFiles
      for (const f of fs) {
        at(f.runtimeEnvironmentId, (o) => o[0].push(f))
      }
      Object.entries(b.strandedEditorDrafts).forEach(([w, l]) =>
        l.forEach((f) => at(f.runtimeEnvironmentId, (o) => (o[1][w] ??= []).push(f)))
      )
      Object.entries(b.browserPagesByWorkspace).forEach(([w, ps]) =>
        at(ps?.[0]?.worktreeId && wtEnv(b, ps[0].worktreeId), (o) => (o[2][w] = ps))
      )
    }
    return out
  }
  const collectAffected = (s: AppState, active: ReadonlyMap<string, unknown>) => {
    const [p, oldWt, hit] = [prevState!, prevWtEnv, new Set<string>()]
    const add = (id?: string | null) => void (id && active.has(id) && hit.add(id))
    const addWt = (wt?: string) => {
      if (wt) {
        ;[oldWt.get(wt), prevWtEnv.get(wt), wtEnv(p, wt), wtEnv(s, wt)].forEach(add)
        active.forEach((_, id) => void (frameDrawnServerWorkspaceIds(id)?.has(wt) && add(id)))
      }
    }
    const addPg = (k: string) => addWt(pageWtById.get(k))
    void (s.openFiles !== p.openFiles && indexFiles(s, add))
    diffKeys(p.editorDrafts, s.editorDrafts, (k) => add(prevFileById.get(k)?.runtimeEnvironmentId))
    const addF = (f: { runtimeEnvironmentId?: string | null }) => add(f.runtimeEnvironmentId)
    const [ps, ss] = [p.strandedEditorDrafts, s.strandedEditorDrafts]
    diffKeys(ps, ss, (k) => [...(ps[k] ?? []), ...(ss[k] ?? [])].forEach(addF))
    diffKeys(p.groupsByWorktree, s.groupsByWorktree, addWt)
    diffKeys(p.activeGroupIdByWorktree, s.activeGroupIdByWorktree, addWt)
    diffKeys(p.browserTabsByWorktree, s.browserTabsByWorktree, addWt)
    const [pb, sb] = [p.browserPagesByWorkspace, s.browserPagesByWorkspace]
    const hitB = (b: { worktreeId: string; browserRuntimeEnvironmentId?: string | null }) =>
      void (addWt(b.worktreeId), add(b.browserRuntimeEnvironmentId))
    diffKeys(
      pb,
      sb,
      (k) => (
        pb[k]?.forEach(hitB),
        sb[k]?.forEach((b) => (hitB(b), pageWtById.set(b.id, b.worktreeId)))
      )
    )
    const [ph, sh] = [p.remoteBrowserPageHandlesByPageId, s.remoteBrowserPageHandlesByPageId]
    diffKeys(ph, sh, (k) => (add(ph[k]?.environmentId), add(sh[k]?.environmentId), addPg(k)))
    diffKeys(p.browserAnnotationsByPageId, s.browserAnnotationsByPageId, addPg)
    return ((prevState = s), hit)
  }
  const noteCold = (s: AppState) => {
    if (!pending.size || !(s.startupSessionHydrated || s.workspaceSessionReady)) {
      return
    }
    if (!coldBaseline) {
      return ((coldBaseline = s), indexFiles(s))
    }
    if (prevState && watchedChanged(prevState, s)) {
      const p = prevState
      collectAffected(s, pending).forEach((id) => {
        const info = pending.get(id) ?? pending.set(id, [new Set(), new Set(), new Set()]).get(id)!
        trackDraftChanges(p.openFiles, p.editorDrafts, s, id, info[0], info[1])
      })
    }
  }
  const get = store.getState
  const api = typeof window === 'undefined' ? undefined : window.api?.session
  const send = (e: string, p: Patch) => (
    patchObserversByEnv.get(e)?.forEach((o) => o(p)),
    api?.savePureClientDesktopOverlay?.(e, p)
  )
  const ensureEntry = (id: string, s: AppState, force: boolean, cold?: Cold) => {
    if (!entries.has(id)) {
      const c = carriedByEnv.get(id)
      void (c && clearCarried(id))
      if (!shouldPersistWorkspaceSession(s)) {
        return (pending.set(id, merge(pending.get(id), c)), noteCold(s))
      }
      pending.delete(id)
      const [ch, cs] = [merge(cold?.[1], c), isColdStartFrozenPureClientEnv(id)]
      const sync = createPureClientDesktopOverlaySync(id, {
        ...(cs ? { initialState: cold?.[0] ?? s, initialSlice: cold?.[2] } : {}),
        ...(ch ? { initialDraftChanges: ch } : {}),
        get leftTexts() {
          return activeBackendOverlaySync.get(id)?.leftTexts
        },
        get afterBackendLoss() {
          return activeBackendOverlaySync.get(id)?.afterBackendLoss
        },
        readState: get,
        sendPatch: send
      })
      const h = {
        flush: () => sync.flush(get()),
        takeUnloadPatch: () => sync.takeUnloadPatch(get())
      }
      entries.set(id, [sync, registerPureClientOverlayHandlers(id, h)])
      void (entries.size === 1 && prevState !== s && indexFiles(s))
      void ((!cs || ch) && sync.sync(s, !cs && force))
    }
  }
  const emptySl = sl0()
  const flushPending = (s: AppState) => {
    noteCold(s)
    const [base, batch] = [coldBaseline ?? s, [...pending]]
    coldBaseline = null
    pending.clear()
    void (prevState !== s && indexFiles(s))
    const cold = new Set(batch.map(([id]) => id).filter(isColdStartFrozenPureClientEnv))
    const sl = partitionCold(base, cold)
    const sOf = (id: string) => (cold.has(id) ? (sl.get(id) ?? emptySl) : undefined)
    batch.forEach(([id, ch]) => ensureEntry(id, s, false, [base, ch, sOf(id)]))
    return batch.length
  }
  const removeEntry = (id: string, keep = false) => {
    void (!keep && clearCarried(id))
    void (pending.delete(id) && !pending.size && (coldBaseline = null))
    const e = entries.get(id)
    void (e && (entries.delete(id), e[1](), e[0].dispose()))
    if (!entries.size && !pending.size) {
      prevState = null
      ;[prevFileById, prevWtEnv, pageWtById].forEach((m) => m.clear())
    }
  }
  const setF = setPureClientPartitionFrozen
  const unsubIpc = api?.onPureClientFrozenChanged?.((e) => setF(e.environmentId, e.frozen))
  listFrozenPureClientEnvs().forEach((id) => pending.set(id, null))
  const s0 = get()
  void (pending.size && (shouldPersistWorkspaceSession(s0) ? flushPending(s0) : noteCold(s0)))
  const unsubFrozen = onF((id, f) => (f ? ensureEntry(id, get(), true) : removeEntry(id)))
  const unsubStore = store.subscribe((s) => {
    if ((!entries.size && !pending.size) || !shouldPersistWorkspaceSession(s)) {
      return noteCold(s)
    }
    if (!pending.size || flushPending(s) !== entries.size) {
      const hit = prevState && watchedChanged(prevState, s) ? collectAffected(s, entries) : null
      hit?.forEach((id) => entries.get(id)?.[0].sync(s, sendsPureClientOverlaysAtOnce()))
    }
  })
  return () => {
    ;[unsubIpc, unsubFrozen, unsubStore].forEach((u) => u?.())
    entries.forEach(([sync], id) => {
      const d = sync.pendingDiscards()
      void (d && saveCarried(id, d[0], d[1]))
      void (sync.hasUnconfirmedChanges() && setF(id, true))
    })
    pending.forEach((i, id) => {
      if (i) {
        const end = [...i[0]].filter((k) => !i[1].has(k))
        void (saveCarried(id, end, i[2]), setF(id, true))
      }
    })
    ;[...pending.keys(), ...entries.keys()].forEach((id) => removeEntry(id, true))
  }
}
