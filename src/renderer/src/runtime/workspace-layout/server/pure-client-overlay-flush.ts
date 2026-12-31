import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { PureClientDesktopOverlayPatch as Patch } from '#shared/workspace-session/pure-client-desktop-overlay'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { changedRecordKeys } from '@/store/keyed-subscriptions/keyed-entity-store'
import {
  frameDrawnServerEnvsForWorkspace,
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

type S = Set<string>
type H = { flush: (force?: boolean) => Promise<boolean> }
type B = { readonly leftTexts: UnsentLeftTexts; readonly afterBackendLoss: boolean }
type Pending = [S, S, S]
type Sl = [OpenFile[], AppState['strandedEditorDrafts'], AppState['browserPagesByWorkspace']]
type Rec = Record<string, unknown> | undefined
const sl0 = (): Sl => [[], {}, {}]
const onF = onPureClientPartitionFrozenChanged
const setF = setPureClientPartitionFrozen
const isCold = isColdStartFrozenPureClientEnv
const handlersByEnvironmentId = new Map<string, H>()
const patchObserversByEnv = new Map<string, Set<(p: Patch) => void>>()
export const activeBackendOverlaySync = new Map<string, B>()
const carriedByEnv = new Map<string, [S, S]>()
let unsubCarried: (() => void) | null = null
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
export const registerPureClientOverlayHandlers = (id: string, h: H) => (
  handlersByEnvironmentId.set(id, h),
  () => void (handlersByEnvironmentId.get(id) === h && handlersByEnvironmentId.delete(id))
)
export const registerFrozenOverlayPatchObserver = (id: string, obs: (p: Patch) => void) => {
  const s = patchObserversByEnv.get(id) ?? patchObserversByEnv.set(id, new Set()).get(id)!
  return (s.add(obs), () => void (s.delete(obs) && !s.size && patchObserversByEnv.delete(id)))
}
export const hasActiveFrozenOverlaySync = (id: string) => !!id && handlersByEnvironmentId.has(id)
export const flushPureClientDesktopOverlay = async (id: string) =>
  (await handlersByEnvironmentId.get(id)?.flush(true)) ?? true
export const flushPureClientDesktopOverlays = async (): Promise<boolean> => {
  sendAtOnceUntil = performance.now() + 15_000
  const res = await Promise.all([...handlersByEnvironmentId.values()].map((h) => h.flush(false)))
  return !res.includes(false)
}
export const sendsPureClientOverlaysAtOnce = () => performance.now() < sendAtOnceUntil
const watched = (a: AppState, b: AppState) =>
  a.openFiles !== b.openFiles ||
  a.editorDrafts !== b.editorDrafts ||
  a.strandedEditorDrafts !== b.strandedEditorDrafts ||
  a.browserPagesByWorkspace !== b.browserPagesByWorkspace ||
  a.remoteBrowserPageHandlesByPageId !== b.remoteBrowserPageHandlesByPageId ||
  a.browserAnnotationsByPageId !== b.browserAnnotationsByPageId ||
  a.browserTabsByWorktree !== b.browserTabsByWorktree ||
  a.groupsByWorktree !== b.groupsByWorktree ||
  a.activeGroupIdByWorktree !== b.activeGroupIdByWorktree
const diffKeys = (a: Rec, b: Rec, fn: (k: string) => void) =>
  void (a !== b && changedRecordKeys(a ?? {}, b ?? {}).forEach(fn))
type Store = { subscribe: (l: (s: AppState) => void) => () => void; getState: () => AppState }
type Cold = [AppState | null, Pending | null, Sl?]
/** Window-wide owner of desktop overlay syncs for every frozen pure-client paired server. */
export function installFrozenPureClientOverlayOwner(store: Store): () => void {
  type Sync = ReturnType<typeof createPureClientDesktopOverlaySync>
  const entries = new Map<string, [Sync, () => void]>()
  const dirtyEnvs = new Set<string>()
  const pending = new Map<string, Pending | null>()
  const pageWtById = new Map<string, string>()
  let [coldBaseline, prevState]: [AppState | null, AppState | null] = [null, null]
  let [prevFileById, prevWtEnv] = [new Map<string, OpenFile>(), new Map<string, string>()]
  const merge = (b: Pending | null | undefined, c?: [S, S]): Pending | null => {
    const o: Pending | null = c ? (b ?? [new Set(), new Set(), new Set()]) : (b ?? null)
    return (c && o && (c[0].forEach((k) => o[0].add(k)), c[1].forEach((k) => o[2].add(k))), o)
  }
  const indexFiles = (s: AppState, add?: (id?: string | null) => void) => {
    const [next, nextWt] = [new Map<string, OpenFile>(), new Map<string, string>()]
    for (const f of s.openFiles) {
      const [p, env] = [prevFileById.get(f.id), f.runtimeEnvironmentId]
      next.set(f.id, f)
      void (env && nextWt.set(f.worktreeId, env))
      prevFileById.delete(f.id)
      void (add && p !== f && (add(env), add(p?.runtimeEnvironmentId)))
    }
    void (add && prevFileById.forEach((p) => add(p.runtimeEnvironmentId)))
    ;[prevFileById, prevWtEnv] = [next, nextWt]
    if (!add) {
      prevState = s
      pageWtById.clear()
      Object.values(s.browserPagesByWorkspace).forEach((ps) =>
        ps.forEach((p) => pageWtById.set(p.id, p.worktreeId))
      )
    }
  }
  const wtEnv = (s: AppState, wt: string) =>
    s.repos ? mirroredRuntimeEnvironmentIdForWorkspace(s, wt) : null
  const partitionCold = (b: AppState, cold: ReadonlySet<string>) => {
    const out = new Map<string, Sl>()
    const at = (id?: string | null) =>
      id && cold.has(id) ? (out.get(id) ?? out.set(id, sl0()).get(id)!) : null
    if (cold.size) {
      const fs = b.openFiles === prevState?.openFiles ? prevFileById.values() : b.openFiles
      for (const f of fs) {
        at(f.runtimeEnvironmentId)?.[0].push(f)
      }
      for (const [w, l] of Object.entries(b.strandedEditorDrafts)) {
        for (const f of l) {
          const o = at(f.runtimeEnvironmentId)?.[1]
          void (o && (o[w] ??= []).push(f))
        }
      }
      for (const [w, ps] of Object.entries(b.browserPagesByWorkspace)) {
        const o = at(ps?.[0]?.worktreeId && wtEnv(b, ps[0].worktreeId))
        void (o && (o[2][w] = ps))
      }
    }
    return out
  }
  const collectAffected = (s: AppState, active: ReadonlyMap<string, unknown>) => {
    const [p, oldWt, hit] = [prevState!, prevWtEnv, new Set<string>()]
    const draftFiles = new Map<string, OpenFile[]>()
    const sameF = s.openFiles === p.openFiles && s.strandedEditorDrafts === p.strandedEditorDrafts
    const add = (id?: string | null) => void (id && active.has(id) && hit.add(id))
    const addWt = (wt?: string) => {
      if (wt) {
        ;[oldWt.get(wt), prevWtEnv.get(wt), wtEnv(p, wt), wtEnv(s, wt)].forEach(add)
        frameDrawnServerEnvsForWorkspace(wt)?.forEach(add)
      }
    }
    const addPg = (k: string) => addWt(pageWtById.get(k))
    void (s.openFiles !== p.openFiles && indexFiles(s, add))
    diffKeys(p.editorDrafts, s.editorDrafts, (k) => {
      const f = prevFileById.get(k)
      const env = f?.runtimeEnvironmentId
      if (env && active.has(env)) {
        hit.add(env)
        void (sameF && (draftFiles.get(env) ?? draftFiles.set(env, []).get(env)!).push(f))
      }
    })
    const [ps, ss] = [p.strandedEditorDrafts, s.strandedEditorDrafts]
    diffKeys(ps, ss, (k) =>
      [...(ps[k] ?? []), ...(ss[k] ?? [])].forEach((f) => add(f.runtimeEnvironmentId))
    )
    diffKeys(p.groupsByWorktree, s.groupsByWorktree, addWt)
    diffKeys(p.activeGroupIdByWorktree, s.activeGroupIdByWorktree, addWt)
    diffKeys(p.browserTabsByWorktree, s.browserTabsByWorktree, addWt)
    const [pb, sb] = [p.browserPagesByWorkspace, s.browserPagesByWorkspace]
    const [remP, keptP] = pb !== sb ? [new Set<string>(), new Set<string>()] : []
    const hitB = (b: { worktreeId: string; browserRuntimeEnvironmentId?: string | null }) =>
      void (addWt(b.worktreeId), add(b.browserRuntimeEnvironmentId))
    diffKeys(pb, sb, (k) => {
      pb[k]?.forEach((b) => (hitB(b), remP?.add(b.id)))
      sb[k]?.forEach((b) => (hitB(b), keptP?.add(b.id), pageWtById.set(b.id, b.worktreeId)))
    })
    const [ph, sh] = [p.remoteBrowserPageHandlesByPageId, s.remoteBrowserPageHandlesByPageId]
    diffKeys(ph, sh, (k) => (add(ph[k]?.environmentId), add(sh[k]?.environmentId), addPg(k)))
    diffKeys(p.browserAnnotationsByPageId, s.browserAnnotationsByPageId, addPg)
    remP?.forEach((id) => void (!keptP?.has(id) && pageWtById.delete(id)))
    return ((prevState = s), [hit, draftFiles] as const)
  }
  const noteCold = (s: AppState) => {
    if (!pending.size || !(s.startupSessionHydrated || s.workspaceSessionReady)) {
      return
    }
    if (!coldBaseline) {
      return ((coldBaseline = s), indexFiles(s))
    }
    const p = prevState
    if (p && watched(p, s)) {
      collectAffected(s, pending)[0].forEach((id) => {
        const info = pending.get(id) ?? pending.set(id, [new Set(), new Set(), new Set()]).get(id)!
        trackDraftChanges(p.openFiles, p.editorDrafts, s, id, info[0], info[1])
      })
    }
  }
  const [get, win] = [store.getState, typeof window === 'undefined' ? undefined : window]
  const [api, hasBackend] = [win?.api?.session, Boolean(win?.api?.ssh?.onBackendConnectionChanged)]
  const flushEntry = (id: string, sync: Sync, s: AppState, force = false): Promise<boolean> => {
    if (prevState && s !== prevState && watched(prevState, s)) {
      collectAffected(s, entries)[0].forEach((k) => dirtyEnvs.add(k))
    }
    return !force && !dirtyEnvs.has(id) && !sync.hasPendingWork()
      ? (sync.markClean(s), Promise.resolve(true))
      : (dirtyEnvs.delete(id), sync.flush(s))
  }
  const onUnload = () => entries.forEach(([sync], id) => void flushEntry(id, sync, get()))
  let onU = false
  const syncUnload = () => {
    const w = typeof win?.addEventListener === 'function' && entries.size > 0
    if (w !== onU) {
      win![w ? 'addEventListener' : 'removeEventListener']('beforeunload', onUnload)
      onU = w
    }
  }
  const send = (e: string, p: Patch) => (
    patchObserversByEnv.get(e)?.forEach((o) => o(p)),
    api?.savePureClientDesktopOverlay?.(e, p)
  )
  const ensureEntry = (id: string, s: AppState, force: boolean, cold?: Cold) => {
    if (entries.has(id)) {
      return
    }
    const c = carriedByEnv.get(id)
    void (c && clearCarried(id))
    if (!shouldPersistWorkspaceSession(s)) {
      return (pending.set(id, merge(pending.get(id), c)), noteCold(s))
    }
    pending.delete(id)
    const [ch, cs] = [merge(cold?.[1], c), isCold(id)]
    const sync = createPureClientDesktopOverlaySync(id, {
      ...(cs ? { initialState: cold?.[0] ?? s, initialSlice: cold?.[2] } : {}),
      ...(ch ? { initialDraftChanges: ch } : {}),
      get leftTexts() {
        return activeBackendOverlaySync.get(id)?.leftTexts
      },
      get afterBackendLoss() {
        return activeBackendOverlaySync.get(id)?.afterBackendLoss
      },
      ownedRecovery: hasBackend,
      readState: get,
      sendPatch: send
    })
    const h: H = { flush: (f) => flushEntry(id, sync, get(), f) }
    entries.set(id, [sync, registerPureClientOverlayHandlers(id, h)])
    syncUnload()
    void (entries.size === 1 && prevState !== s && indexFiles(s))
    void ((!cs || ch) && sync.sync(s, !cs && force))
  }
  const flushPending = (s: AppState) => {
    noteCold(s)
    const [base, batch] = [coldBaseline ?? s, [...pending]]
    coldBaseline = null
    pending.clear()
    void (prevState !== s && indexFiles(s))
    const sl = partitionCold(base, new Set(batch.map(([id]) => id).filter(isCold)))
    const slice = (id: string) => sl.get(id) ?? (isCold(id) ? sl0() : undefined)
    batch.forEach(([id, ch]) => ensureEntry(id, s, false, [base, ch, slice(id)]))
    return batch.length
  }
  const removeEntry = (id: string, keep = false) => {
    dirtyEnvs.delete(id)
    void (!keep && (clearCarried(id), activeBackendOverlaySync.delete(id)))
    void (pending.delete(id) && !pending.size && (coldBaseline = null))
    const e = entries.get(id)
    void (e && (entries.delete(id), e[1](), e[0].dispose(), syncUnload()))
    if (!entries.size && !pending.size) {
      prevState = null
      ;[prevFileById, prevWtEnv, pageWtById].forEach((m) => m.clear())
    }
  }
  listFrozenPureClientEnvs().forEach((id) => pending.set(id, null))
  const s0 = get()
  void (pending.size && (shouldPersistWorkspaceSession(s0) ? flushPending(s0) : noteCold(s0)))
  const unsub = [
    api?.onPureClientFrozenChanged?.((e) => setF(e.environmentId, e.frozen)),
    onF((id, f) => (f ? ensureEntry(id, get(), true) : removeEntry(id))),
    store.subscribe((s) => {
      if ((!entries.size && !pending.size) || !shouldPersistWorkspaceSession(s)) {
        return noteCold(s)
      }
      if (!pending.size || flushPending(s) !== entries.size) {
        const res = prevState && watched(prevState, s) ? collectAffected(s, entries) : null
        const atOnce = sendsPureClientOverlaysAtOnce()
        res?.[0].forEach((id) => entries.get(id)?.[0].sync(s, atOnce, res[1].get(id)))
      }
    })
  ]
  return () => {
    unsub.forEach((u) => u?.())
    entries.forEach(([sync], id) => {
      const d = sync.pendingDiscards()
      void (d && saveCarried(id, d[0], d[1]))
      void (sync.hasPendingWork() && setF(id, true))
    })
    pending.forEach((i, id) => {
      if (i) {
        saveCarried(
          id,
          [...i[0]].filter((k) => !i[1].has(k)),
          i[2]
        )
        setF(id, true)
      }
    })
    ;[...pending.keys(), ...entries.keys()].forEach((id) => removeEntry(id, true))
  }
}
