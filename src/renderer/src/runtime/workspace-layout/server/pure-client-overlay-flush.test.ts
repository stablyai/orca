import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch as Patch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import {
  commitBrowserPageHandleOwnership,
  copyBrowserPageHandles
} from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppState } from '@/store/types'
import { browserPagesPatch } from '@/store/workspace-layout/frames/frame-browser-pages-patch'
import {
  isColdStartFrozenPureClientEnv,
  isPureClientPartitionFrozenHost,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  createPureClientFreezeController,
  onOverlayBackendConnection,
  scheduleRecoveringTexts
} from './pure-client-freeze-controller'
import { createServerStreamReconciler, recoveringTexts } from './server-layout-stream-policy'
import {
  flushPureClientDesktopOverlays,
  installFrozenPureClientOverlayOwner
} from './pure-client-overlay-flush'

const [ENV, OTHER, WS, FP] = ['env-owner', 'env-cold', 'repo::/srv/ws-1', '/srv/ws-1/a.txt']
const [HOST, KEY] = [toRuntimeExecutionHostId(ENV), pureClientDraftTabKey(WS, FP)]
const fileOf = (id: string, env?: string) => ({
  id,
  filePath: id,
  relativePath: id,
  worktreeId: WS,
  language: 'txt',
  mode: 'edit' as const,
  isDirty: true,
  runtimeEnvironmentId: env
})
const gOf = [{ id: 'g-1', worktreeId: WS, activeTabId: FP, tabOrder: [FP] }]
const seedOf = (base: AppState, d: string, hydrationSucceeded = true): AppState => ({
  ...base,
  workspaceSessionReady: true,
  hydrationSucceeded,
  groupsByWorktree: { [WS]: gOf },
  openFiles: [fileOf(FP, ENV)],
  editorDrafts: { [FP]: d }
})
const clearEnvs = () => [ENV, OTHER].forEach((id) => setPureClientPartitionFrozen(id, false))
const [tick, mt] = [(ms = 500) => vi.advanceTimersByTimeAsync(ms), () => Promise.resolve()]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test fixtures
const asFix = <T>(x: unknown): T => x as T
const reconcile = (blocked: boolean) => {
  const b = { snapshot: { verification: 'blocked' as const, retired: false } }
  const st = asFix<never>(new Map(blocked ? [[ENV, b]] : []))
  createServerStreamReconciler(
    () => st,
    () => ({ close: () => {}, gated: () => new Set<string>() })
  ).reconcile(asFix<never>(blocked ? [{ id: ENV }] : []), st)
}

describe('installFrozenPureClientOverlayOwner', () => {
  afterEach(() => (clearEnvs(), vi.useRealTimers(), vi.unstubAllGlobals()))

  it('persists edits, discards, remounts, recovery lifecycle, flushes, and handle reorders', async () => {
    vi.useFakeTimers()
    type Ev = { environmentId: string; frozen: boolean }
    type Def = { res: (v: boolean) => void; rej: (e: Error) => void }
    type Ctrl = ReturnType<typeof createPureClientFreezeController>
    type Body = (remount: () => void, c: Ctrl) => Promise<(() => void) | void>
    const [sent, ls, def]: [Patch[], Set<(e: Ev) => void>, Def[]] = [[], new Set(), []]
    let [mode, frozenList]: ['ok' | 'false' | 'false1' | 'defer', string[]] = ['ok', [ENV]]
    const api = {
      get: async () => getDefaultWorkspaceSession(),
      listPureClientFrozen: async () => frozenList,
      setPureClientFrozen: () => true,
      savePureClientDesktopOverlay: (_e: string, p: Patch) => {
        sent.push(p)
        return mode === 'defer'
          ? new Promise<boolean>((res, rej) => void def.push({ res, rej }))
          : Promise.resolve(mode === 'false1' ? ((mode = 'ok'), false) : mode === 'ok')
      },
      onPureClientFrozenChanged: (cb: (e: Ev) => void) => (ls.add(cb), () => ls.delete(cb))
    }
    vi.stubGlobal('window', { api: { session: api } })
    const [store, file] = [createTestStore(), fileOf(FP, ENV)]
    const [base, set] = [store.getInitialState(), (p: Partial<AppState>) => store.setState(p)]
    const [gs, leave] = [store.getState, () => set({ openFiles: [], editorDrafts: {} })]
    const edit = (d: string, id = FP) => gs().setEditorDraft(id, d)
    const discard = () => (gs().clearEditorDraft(FP), gs().markFileDirty(FP, false))
    const emit = (frozen: boolean) => ls.forEach((cb) => cb({ environmentId: ENV, frozen }))
    const draft = () => sent.at(-1)?.draftsSet?.[KEY]?.dirtyDraftContent
    const cold = async (next: AppState) => {
      void ((sent.length = 0), store.setState(base, true))
      await fetchWorkspaceSessionWithRuntimeHostOwners(api, [])
      set(next)
    }
    set(seedOf(base, 'init'))
    let stop = installFrozenPureClientOverlayOwner(store)
    const ctrl = createPureClientFreezeController(ENV, store.getState)
    try {
      await tick(Math.ceil(performance.now()) + 20_000)
      void (ctrl.settle(true, false), await mt(), (sent.length = 0))
      void (ctrl.close(true), ctrl.unfreeze(false), edit('after'), await tick(600))
      const r0 = [isPureClientPartitionFrozenHost(HOST), draft(), sent.at(-1)?.workspacesGone]
      expect(r0).toEqual([true, 'after', undefined])
      emit(false)
      let res!: (envs: string[]) => void
      const fetchHosts = fetchWorkspaceSessionWithRuntimeHostOwners
      const list = () => new Promise<string[]>((r) => (res = r))
      const race = fetchHosts({ ...api, listPureClientFrozen: list }, [])
      void (await mt(), emit(false), res([ENV]), await race)
      expect(isPureClientPartitionFrozenHost(HOST)).toBe(false)
      frozenList = [ENV, OTHER]
      await cold({
        ...seedOf(base, 'A', false),
        openFiles: [file, fileOf('/b', OTHER), fileOf('/l')],
        editorDrafts: { [FP]: 'A', '/b': 'X', '/l': 'L0' }
      })
      void (edit('L1', '/l'), set({ hydrationSucceeded: true }), await tick(1_000))
      expect([isColdStartFrozenPureClientEnv(ENV), vi.getTimerCount(), sent]).toEqual([true, 0, []])
      void (edit('B'), stop(), (stop = installFrozenPureClientOverlayOwner(store)), await tick(600))
      expect([sent.length, draft()]).toEqual([1, 'B'])
      clearEnvs()
      const end = expect.objectContaining({ draftsRemove: [KEY], draftsEnded: [KEY] })
      for (const kind of ['pre', 'post', 'unfreeze'] as const) {
        void (kind === 'pre'
          ? await cold(seedOf(base, 'A', false))
          : (set(seedOf(base, 'A')), await tick(600), (mode = 'false')))
        void (discard(), set({ openFiles: [] }), stop())
        void (kind === 'unfreeze' && (clearEnvs(), setPureClientPartitionFrozen(ENV, true)))
        void ((mode = 'ok'), (sent.length = 0), (stop = installFrozenPureClientOverlayOwner(store)))
        void (kind === 'pre' && set({ hydrationSucceeded: true }), await tick(600))
        const bad = sent.some((p) => p.draftsRemove || p.draftsEnded)
        expect(kind === 'unfreeze' ? bad : sent.at(-1)).toEqual(kind === 'unfreeze' ? false : end)
      }
    } finally {
      stop()
    }
    vi.stubGlobal('window', {
      api: { ssh: { onBackendConnectionChanged: () => {} }, session: api }
    })
    const conn = (b: boolean) => onOverlayBackendConnection(b, store.getState)
    const fl = flushPureClientDesktopOverlays
    const reopen = (d: string) => set({ openFiles: [file], editorDrafts: { [FP]: d } })
    const settle = async (...ops: [number, boolean?][]) => {
      for (const [i, ok] of ops) {
        void (ok ? def.at(i)!.res(true) : def.at(i)!.rej(new Error('x')))
        await mt()
      }
    }
    const deferEdit = async (d: string) => ((mode = 'defer'), edit(d), await tick())
    const run = async (body: Body, post?: (drafts: unknown[]) => Promise<void>) => {
      void (clearEnvs(), (def.length = 0), (sent.length = 0), (mode = 'ok'))
      store.setState(seedOf(base, 'init'), true)
      setPureClientPartitionFrozen(ENV, true, { coldStart: true })
      let stopRun = installFrozenPureClientOverlayOwner(store)
      const c = createPureClientFreezeController(ENV, store.getState)
      void (c.settle(true, false), await mt())
      try {
        const rem = () => (stopRun(), (stopRun = installFrozenPureClientOverlayOwner(store)))
        const after = await body(rem, c)
        void ((mode = 'ok'), conn(false), c.close(true), after?.(), reconcile(true))
        void ((sent.length = 0), conn(true), await mt())
        const drafts = sent.map((p) => p.draftsSet?.[KEY])
        return (await post?.(drafts), drafts)
      } finally {
        stopRun()
      }
    }
    const rec = (d: string) => [
      expect.objectContaining({ dirtyDraftContent: d, startedHere: true })
    ]
    const check = async (b: Body, exp: unknown) => expect(await run(b)).toEqual(exp)
    for (const nf of [true, false]) {
      await check(async (remount) => {
        void (await deferEdit('older'), leave(), remount(), reopen('newest'), await tick(), leave())
        await settle([nf ? 1 : 0], [nf ? 0 : 1])
      }, rec('newest'))
    }
    await check(async () => {
      void ((mode = 'defer'), discard(), store.getState().markFileDirty(FP, true), edit('newest'))
      void (await tick(), leave(), await settle([1], [0]))
    }, rec('newest'))
    await check(
      async () => void (await deferEdit('older'), discard(), leave(), await settle([1, true], [0])),
      []
    )
    await check(async () => void (edit('held'), await tick()), rec('held'))
    await check(
      async (_r, c) => void (await deferEdit('cbl'), leave(), c.close(true), await settle([0])),
      rec('cbl')
    )
    for (const after of [false, true]) {
      const unfr = () => setPureClientPartitionFrozen(ENV, false)
      await check(async () => {
        void (await deferEdit('older'), leave(), !after && unfr(), await settle([0]))
        return after ? unfr : undefined
      }, [])
    }
    await run(
      async () => void (await deferEdit('newest'), leave(), await settle([0])),
      async (drafts) => {
        expect(drafts).toEqual(rec('newest'))
        void ((sent.length = 0), reopen('replacement'), scheduleRecoveringTexts(), await tick())
        void (discard(), leave(), await tick())
        const tag = (p: Patch) =>
          p.draftsEnded?.length ? 'end' : p.draftsSet?.[KEY]?.dirtyDraftContent
        expect(sent.map(tag)).toEqual(['replacement', 'end'])
        void ((sent.length = 0), conn(false), conn(true), await mt())
        expect([sent, recoveringTexts.size]).toEqual([[], 0])
        set({ openFiles: [file, fileOf('/l')], editorDrafts: { [FP]: 'A', '/l': 'L0' } })
        await fl()
        void ((sent.length = 0), edit('L1', '/l'))
        expect([await fl(), sent.length]).toEqual([true, 0])
        edit('fast-1')
        expect(sent.map(tag)).toEqual(['fast-1'])
        void (await deferEdit('retry-me'), (mode = 'ok'), leave(), await settle([-1]))
        void (conn(false), (mode = 'false1'), conn(true))
        expect([await fl(), await fl()]).toEqual([false, true])
        const p1 = def.length
        void ((mode = 'defer'), reopen('v1'), leave(), await settle([p1]))
        void (conn(false), (mode = 'defer'), conn(true), await mt())
        const oldAck = def.length - 1
        void ((mode = 'ok'), reopen('rep'), discard(), leave())
        const p2 = def.length
        void ((mode = 'defer'), reopen('last'), leave(), def[p2]!.res(false), await mt())
        void (await settle([oldAck, true]), (mode = 'ok'), (sent.length = 0))
        void (conn(false), conn(true), await mt())
        expect(sent.map(tag)).toEqual(['last'])
        void (reconcile(false), expect(recoveringTexts.size).toBe(0))
      }
    )
    const [hd, F, A] = [
      (r: string) => ({ environmentId: ENV, remotePageId: r }),
      'full-resync',
      'addressed'
    ]
    const mk = (t: string, r: string) =>
      asFix<AppState>({
        browserTabsByWorktree: { w: [{ id: t }, { id: 'k' }] },
        browserPagesByWorkspace: { [t]: [{ id: 'a' }], k: [{ id: 'b' }] },
        remoteBrowserPageHandlesByPageId: { a: hd(r), b: hd('b') },
        unifiedTabsByWorktree: {},
        browserAnnotationsByPageId: {},
        browserAnnotationMarkerIdsByPageId: {}
      })
    const st = mk('t1', 'a')
    const prev = st.remoteBrowserPageHandlesByPageId
    const kind = (b: typeof prev, x: typeof prev) => (
      commitBrowserPageHandleOwnership(b, x, true),
      readRecordChanges(x, b)?.kind
    )
    const outer = Object.assign(copyBrowserPageHandles(prev, ['b']), { b: hd('b2') })
    const inner = browserPagesPatch(st, mk('t2', 'a2'), ['w']).remoteBrowserPageHandlesByPageId!
    const inP = () => Object.assign(copyBrowserPageHandles(prev, ['a']), { a: hd('a3') })
    expect([kind(prev, inner), kind(inner, outer), kind(prev, inP())]).toEqual([F, F, A])
  })
})
