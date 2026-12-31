import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch as Patch
} from '#shared/workspace-session/pure-client-desktop-overlay'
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
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { trackDraftChanges } from './ended-editor-drafts'

type OF = AppState['openFiles'][number]
type S = Set<string>
type Sl = [OF[], AppState['strandedEditorDrafts'], AppState['browserPagesByWorkspace']]
type Cold = [AppState, [S, S, S] | null, Sl?]
type H = { flush: (f?: boolean) => Promise<boolean> }
type R<T> = Readonly<Record<string, T>> | undefined
const [D, SEL, BR, ALL] = [1, 2, 4, 7]
const [onF, setF] = [onPureClientPartitionFrozenChanged, setPureClientPartitionFrozen]
const [isCold, canPersist] = [isColdStartFrozenPureClientEnv, shouldPersistWorkspaceSession]
const [tabKey, wtOwner] = [pureClientDraftTabKey, mirroredRuntimeEnvironmentIdForWorkspace]
const handlersByEnvironmentId = new Map<string, H>()
const patchObserversByEnv = new Map<string, Set<(p: Patch) => void>>()
const cMap = new Map<string, [S, S]>()
let [unC, sendAtOnceUntil]: [(() => void) | null, number] = [null, 0]
const put = (m: Map<string, OF[]>, k: string, v: OF) => (m.get(k) ?? m.set(k, []).get(k)!).push(v)
const clr = (id: string) => void (cMap.delete(id) && !cMap.size && (unC?.(), (unC = null)))
const saveC = (id: string, ended: S | string[], rem: S) => {
  const [e, r] = cMap.get(id) ?? [new Set(), new Set()]
  void (ended.forEach((k) => e.add(k)), rem.forEach((k) => r.add(k)))
  void ((e.size || r.size) && (cMap.set(id, [e, r]), (unC ??= onF((k, f) => !f && clr(k)))))
}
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
  const all = [...handlersByEnvironmentId.values()].map((h) => h.flush(false))
  return !(await Promise.all(all)).includes(false)
}
export const sendsPureClientOverlaysAtOnce = () => performance.now() < sendAtOnceUntil
const dk = <T>(a: R<T>, b: R<T>, fn: (k: string) => void) =>
  void (a !== b && changedRecordKeys(a ?? {}, b ?? {}).forEach(fn))

/** Window-wide owner of desktop overlay syncs for every frozen pure-client paired server. */
export function installFrozenPureClientOverlayOwner(store: {
  subscribe: (l: (s: AppState) => void) => () => void
  getState: () => AppState
}): () => void {
  type Sync = ReturnType<typeof createPureClientDesktopOverlaySync>
  type Entry = [Sync, () => void, number, AppState | null]
  const [entries, pending] = [new Map<string, Entry>(), new Map<string, [S, S, S] | null>()]
  const pageWtById = new Map<string, string>()
  let [coldBaseline, prevState]: [AppState | null, AppState | null] = [null, null]
  let [prevFileById, prevWtEnv] = [new Map<string, OF>(), new Map<string, string>()]
  let tabFilesByKey = new Map<string, OF[]>()
  const [get, win] = [store.getState, typeof window === 'undefined' ? undefined : window]
  const [api, hasBackend] = [win?.api?.session, Boolean(win?.api?.ssh?.onBackendConnectionChanged)]
  const wtEnv = (s: AppState, wt: string) => (s.repos ? wtOwner(s, wt) : null)
  const merge = (b: [S, S, S] | null | undefined, c?: [S, S]): [S, S, S] | null => {
    const o = c ? (b ?? [new Set(), new Set(), new Set()]) : (b ?? null)
    return (c && o && (c[0].forEach((k) => o[0].add(k)), c[1].forEach((k) => o[2].add(k))), o)
  }
  const indexFiles = (s: AppState, add?: (id?: string | null) => void) => {
    const [nF, nW, nK] = [new Map<string, OF>(), new Map<string, string>(), new Map<string, OF[]>()]
    for (const f of s.openFiles) {
      const [p, env] = [prevFileById.get(f.id), f.runtimeEnvironmentId]
      void (nF.set(f.id, f), prevFileById.delete(f.id))
      void (env && (nW.set(f.worktreeId, env), put(nK, tabKey(f.worktreeId, f.filePath), f)))
      void (add && p !== f && (add(env), add(p?.runtimeEnvironmentId)))
    }
    void (add && prevFileById.forEach((p) => add(p.runtimeEnvironmentId)))
    ;[prevFileById, prevWtEnv, tabFilesByKey] = [nF, nW, nK]
    if (!add) {
      void ((prevState = s), pageWtById.clear())
      for (const ps of Object.values(s.browserPagesByWorkspace)) {
        ps.forEach((p) => pageWtById.set(p.id, p.worktreeId))
      }
    }
  }
  const partitionCold = (b: AppState, cold: ReadonlySet<string>) => {
    const out = new Map<string, Sl>()
    const at = (id?: string | null) =>
      id && cold.has(id) ? (out.get(id) ?? out.set(id, [[], {}, {}]).get(id)!) : null
    for (const f of b.openFiles === prevState?.openFiles ? prevFileById.values() : b.openFiles) {
      at(f.runtimeEnvironmentId)?.[0].push(f)
    }
    for (const [w, l] of Object.entries(b.strandedEditorDrafts)) {
      l.forEach((f) => {
        const o = at(f.runtimeEnvironmentId)?.[1]
        void (o && (o[w] ??= []).push(f))
      })
    }
    for (const [w, ps] of Object.entries(b.browserPagesByWorkspace)) {
      const o = at(ps?.[0]?.worktreeId && wtEnv(b, ps[0].worktreeId))
      void (o && (o[2][w] = ps))
    }
    return out
  }
  const collectAffected = (s: AppState, act: ReadonlyMap<string, unknown>, me = false) => {
    const [p, oldWt, hit, df] = [prevState!, prevWtEnv, new Set<string>(), new Map<string, OF[]>()]
    const sameF = s.openFiles === p.openFiles && s.strandedEditorDrafts === p.strandedEditorDrafts
    const mark = (id: string | null | undefined, b: number) => {
      const e = id && act.has(id) ? (hit.add(id), me ? entries.get(id) : undefined) : undefined
      void (e && ((e[2] |= b), (e[3] = s)))
    }
    const markWt = (wt: string | undefined, b: number) => {
      if (wt) {
        ;[oldWt.get(wt), prevWtEnv.get(wt), wtEnv(p, wt), wtEnv(s, wt)].forEach((x) => mark(x, b))
        frameDrawnServerEnvsForWorkspace(wt)?.forEach((x) => mark(x, b))
      }
    }
    void (s.openFiles !== p.openFiles && indexFiles(s, (id) => mark(id, D)))
    dk(p.editorDrafts, s.editorDrafts, (k) => {
      const f = prevFileById.get(k)
      const e = f?.runtimeEnvironmentId
      void (e && act.has(e) && (mark(e, D), sameF && put(df, e, f)))
    })
    const [ps, ss] = [p.strandedEditorDrafts, s.strandedEditorDrafts]
    dk(ps, ss, (k) =>
      [...(ps[k] ?? []), ...(ss[k] ?? [])].forEach((f) => mark(f.runtimeEnvironmentId, D))
    )
    dk(p.groupsByWorktree, s.groupsByWorktree, (w) => markWt(w, ALL))
    dk(p.activeGroupIdByWorktree, s.activeGroupIdByWorktree, (w) => markWt(w, SEL))
    dk(p.browserTabsByWorktree, s.browserTabsByWorktree, (w) => markWt(w, BR))
    const [pb, sb] = [p.browserPagesByWorkspace, s.browserPagesByWorkspace]
    if (pb !== sb) {
      const [rem, kept] = [new Set<string>(), new Set<string>()]
      const hitB = (b: { worktreeId: string; browserRuntimeEnvironmentId?: string | null }) =>
        void (markWt(b.worktreeId, BR), mark(b.browserRuntimeEnvironmentId, BR))
      dk(pb, sb, (k) => {
        pb[k]?.forEach((b) => (hitB(b), rem.add(b.id)))
        sb[k]?.forEach((b) => (hitB(b), kept.add(b.id), pageWtById.set(b.id, b.worktreeId)))
      })
      rem.forEach((id) => !kept.has(id) && pageWtById.delete(id))
    }
    const [ph, sh] = [p.remoteBrowserPageHandlesByPageId, s.remoteBrowserPageHandlesByPageId]
    const ann = (k: string) => markWt(pageWtById.get(k), BR)
    dk(ph, sh, (k) => (mark(ph[k]?.environmentId, BR), mark(sh[k]?.environmentId, BR), ann(k)))
    dk(p.browserAnnotationsByPageId, s.browserAnnotationsByPageId, ann)
    return ((prevState = s), [hit, df] as const)
  }
  const noteCold = (s: AppState) => {
    if (!pending.size || !(s.startupSessionHydrated || s.workspaceSessionReady)) {
      return
    }
    const p = coldBaseline ? prevState : ((coldBaseline = s), indexFiles(s), null)
    if (p && p !== s) {
      collectAffected(s, pending)[0].forEach((id) => {
        const i = pending.get(id) ?? pending.set(id, [new Set(), new Set(), new Set()]).get(id)!
        trackDraftChanges(p.openFiles, p.editorDrafts, s, id, i[0], i[1])
      })
    }
  }
  const flushEntry = (e: Entry, s: AppState, f = false): Promise<boolean> => (
    void (prevState && s !== prevState && collectAffected(s, entries, true)),
    !f && !e[2] && !e[0].hasPendingWork()
      ? (e[0].markClean(s), Promise.resolve(true))
      : (void (!f && e[2] !== ALL && e[0].markClean(s, ALL & ~e[2])), e[0].flush(s))
  )
  const onUnload = () => entries.forEach((e) => void flushEntry(e, get()))
  const lookup = (st: Pick<AppState, 'openFiles'>, tk: string) =>
    st.openFiles === prevState?.openFiles ? (tabFilesByKey.get(tk) ?? []) : null
  const ensureEntry = (id: string, s: AppState, force: boolean, cold?: Cold) => {
    if (entries.has(id)) {
      return
    }
    const c = cMap.get(id)
    void (c && clr(id))
    if (!canPersist(s)) {
      return (pending.set(id, merge(pending.get(id), c)), noteCold(s))
    }
    pending.delete(id)
    const [ch, cs] = [merge(cold?.[1], c), isCold(id)]
    let e: Entry | undefined
    const sync = createPureClientDesktopOverlaySync(id, {
      ...(cs ? { initialState: cold?.[0] ?? s, initialSlice: cold?.[2] } : {}),
      ...(ch ? { initialDraftChanges: ch } : {}),
      ownedRecovery: hasBackend,
      readState: get,
      lookupTabFiles: lookup,
      onFlushed: (st) => void (e && (st === e[3] || st === prevState) && (e[2] = 0)),
      sendPatch: (ev, p) => (
        patchObserversByEnv.get(ev)?.forEach((o) => o(p)),
        api?.savePureClientDesktopOverlay?.(ev, p)
      )
    })
    e = [sync, () => {}, 0, null]
    e[1] = registerPureClientOverlayHandlers(id, { flush: (f) => flushEntry(e!, get(), f) })
    entries.set(id, e)
    void (entries.size === 1 && win?.addEventListener?.('beforeunload', onUnload))
    void (entries.size === 1 && prevState !== s && indexFiles(s))
    void ((!cs || ch) && sync.sync(s, !cs && force))
  }
  const flushPending = (s: AppState) => {
    noteCold(s)
    const [base, batch] = [coldBaseline ?? s, [...pending]]
    void ((coldBaseline = null), pending.clear(), prevState !== s && indexFiles(s))
    const cold = new Set(batch.map(([id]) => id).filter(isCold))
    const sl = cold.size ? partitionCold(base, cold) : null
    batch.forEach(([id, ch]) =>
      ensureEntry(id, s, false, [base, ch, sl?.get(id) ?? (isCold(id) ? [[], {}, {}] : undefined)])
    )
    return batch.length
  }
  const removeEntry = (id: string, keep = false) => {
    const e = entries.get(id)
    void (!keep && clr(id), pending.delete(id) && !pending.size && (coldBaseline = null))
    void (e && (entries.delete(id), e[1](), e[0].dispose()))
    void (e && !entries.size && win?.removeEventListener?.('beforeunload', onUnload))
    if (!entries.size && !pending.size) {
      prevState = null
      ;[prevFileById, prevWtEnv, pageWtById, tabFilesByKey].forEach((m) => m.clear())
    }
  }
  listFrozenPureClientEnvs().forEach((id) => pending.set(id, null))
  const s0 = get()
  void (pending.size && (canPersist(s0) ? flushPending(s0) : noteCold(s0)))
  const unsub = [
    api?.onPureClientFrozenChanged?.((e) => setF(e.environmentId, e.frozen)),
    onF((id, f) => (f ? ensureEntry(id, get(), true) : removeEntry(id))),
    store.subscribe((s) => {
      if ((!entries.size && !pending.size) || !canPersist(s)) {
        return noteCold(s)
      }
      if ((pending.size && flushPending(s) === entries.size) || !prevState || prevState === s) {
        return
      }
      const [hit, df] = collectAffected(s, entries, true)
      hit.forEach((id) => {
        const e = entries.get(id)!
        void (e[2] !== ALL && e[0].markClean(s, ALL & ~e[2]))
        e[0].sync(s, sendsPureClientOverlaysAtOnce(), df.get(id))
      })
    })
  ]
  return () => {
    unsub.forEach((u) => u?.())
    entries.forEach(([s], id) => {
      const d = s.pendingDiscards()
      void ((d && saveC(id, d[0], d[1]), s.hasPendingWork()) && setF(id, true))
    })
    pending.forEach((i, id) => {
      const e = i && [...i[0]].filter((k) => !i[1].has(k))
      void (e && (saveC(id, e, i[2]), setF(id, true)))
    })
    ;[...pending.keys(), ...entries.keys()].forEach((id) => removeEntry(id, true))
  }
}
