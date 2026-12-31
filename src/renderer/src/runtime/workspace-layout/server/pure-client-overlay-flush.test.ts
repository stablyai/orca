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
const ENDED = { draftsRemove: [KEY], draftsEnded: [KEY] }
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
const seedOf = (base: AppState, d: string, h = true): AppState => ({
  ...base,
  workspaceSessionReady: true,
  hydrationSucceeded: h,
  groupsByWorktree: { [WS]: gOf },
  openFiles: [fileOf(FP, ENV)],
  editorDrafts: { [FP]: d }
})
const clearEnvs = () => [ENV, OTHER].forEach((id) => setPureClientPartitionFrozen(id, false))
const [tick, mt] = [(ms = 500) => vi.advanceTimersByTimeAsync(ms), () => Promise.resolve()]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test fixtures
const asFixture = <T>(x: unknown): T => x as T
const reconcile = (blocked: boolean) => {
  const b = { snapshot: { verification: 'blocked' as const, retired: false } }
  const st = asFixture<never>(new Map(blocked ? [[ENV, b]] : []))
  const envs = asFixture<never>(blocked ? [{ id: ENV }] : [])
  createServerStreamReconciler(
    () => st,
    () => ({ close: () => {}, gated: () => new Set<string>() })
  ).reconcile(envs, st)
}

describe('installFrozenPureClientOverlayOwner', () => {
  afterEach(() => (clearEnvs(), vi.useRealTimers(), vi.unstubAllGlobals()))

  it('persists edits, discards, remounts, recovery lifecycle, flushes, and handle reorders', async () => {
    vi.useFakeTimers()
    type Ev = { environmentId: string; frozen: boolean }
    type Def = { res: (v: boolean) => void; rej: (e: Error) => void }
    const [sent, ls, def]: [Patch[], Set<(e: Ev) => void>, Def[]] = [[], new Set(), []]
    let [mode, frozenList]: ['ok' | 'false' | 'false1' | 'defer', string[]] = ['ok', [ENV]]
    const api = {
      get: async () => getDefaultWorkspaceSession(),
      listPureClientFrozen: async () => frozenList,
      setPureClientFrozen: () => true,
      savePureClientDesktopOverlay: (_e: string, p: Patch) => {
        sent.push(p)
        if (mode === 'defer') {
          return new Promise<boolean>((res, rej) => void def.push({ res, rej }))
        }
        return Promise.resolve(mode === 'false1' ? ((mode = 'ok'), false) : mode === 'ok')
      },
      onPureClientFrozenChanged: (cb: (e: Ev) => void) => (ls.add(cb), () => ls.delete(cb))
    }
    vi.stubGlobal('window', { api: { session: api } })
    const [store, file] = [createTestStore(), fileOf(FP, ENV)]
    const [base, set] = [store.getInitialState(), (p: Partial<AppState>) => store.setState(p)]
    const edit = (d: string, id = FP) => store.getState().setEditorDraft(id, d)
    const leave = () => set({ openFiles: [], editorDrafts: {} })
    const discard = () => (
      store.getState().clearEditorDraft(FP),
      store.getState().markFileDirty(FP, false)
    )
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
      void (ctrl.close(true), ctrl.unfreeze(false), edit('after'))
      await tick(600)
      expect([isPureClientPartitionFrozenHost(HOST), draft(), sent.at(-1)?.workspacesGone]).toEqual(
        [true, 'after', undefined]
      )
      emit(false)
      let res!: (envs: string[]) => void
      const race = fetchWorkspaceSessionWithRuntimeHostOwners(
        { ...api, listPureClientFrozen: () => new Promise<string[]>((r) => (res = r)) },
        []
      )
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
      for (const kind of ['pre', 'post', 'unfreeze'] as const) {
        void (kind === 'pre'
          ? await cold(seedOf(base, 'A', false))
          : (set(seedOf(base, 'A')), await tick(600), (mode = 'false')))
        void (discard(), set({ openFiles: [] }), stop())
        void (kind === 'unfreeze' && (clearEnvs(), setPureClientPartitionFrozen(ENV, true)))
        void ((mode = 'ok'), (sent.length = 0), (stop = installFrozenPureClientOverlayOwner(store)))
        void (kind === 'pre' && set({ hydrationSucceeded: true }), await tick(600))
        const bad = sent.some((p) => p.draftsRemove || p.draftsEnded)
        expect(kind === 'unfreeze' ? bad : sent.at(-1)).toEqual(
          kind === 'unfreeze' ? false : expect.objectContaining(ENDED)
        )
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
    const run = async (
      body: (remount: () => void) => Promise<(() => void) | void>,
      post?: (drafts: unknown[]) => Promise<void>
    ) => {
      void (clearEnvs(), (def.length = 0), (sent.length = 0), (mode = 'ok'))
      store.setState(seedOf(base, 'init'), true)
      setPureClientPartitionFrozen(ENV, true, { coldStart: true })
      let stopRun = installFrozenPureClientOverlayOwner(store)
      const c = createPureClientFreezeController(ENV, store.getState)
      void (c.settle(true, false), await mt())
      try {
        const after = await body(
          () => (stopRun(), (stopRun = installFrozenPureClientOverlayOwner(store)))
        )
        void ((mode = 'ok'), conn(false), c.close(true), after?.(), reconcile(true))
        void ((sent.length = 0), conn(true), await mt())
        const drafts = sent.map((p) => p.draftsSet?.[KEY])
        await post?.(drafts)
        return drafts
      } finally {
        stopRun()
      }
    }
    const newest = [expect.objectContaining({ dirtyDraftContent: 'newest', startedHere: true })]
    const check = async (b: (remount: () => void) => Promise<(() => void) | void>, exp: unknown) =>
      expect(await run(b)).toEqual(exp)
    for (const nf of [true, false]) {
      await check(async (remount) => {
        void (await deferEdit('older'), leave(), remount(), reopen('newest'), await tick(), leave())
        await settle([nf ? 1 : 0], [nf ? 0 : 1])
      }, newest)
    }
    await check(async () => {
      void ((mode = 'defer'), discard(), store.getState().markFileDirty(FP, true), edit('newest'))
      void (await tick(), leave(), await settle([1], [0]))
    }, newest)
    await check(
      async () => (await deferEdit('older'), discard(), leave(), await settle([1, true], [0])),
      []
    )
    for (const after of [false, true]) {
      const unfr = () => setPureClientPartitionFrozen(ENV, false)
      await check(async () => {
        void (await deferEdit('older'), leave(), !after && unfr(), await settle([0]))
        return after ? unfr : undefined
      }, [])
    }
    await run(
      async () => (await deferEdit('newest'), leave(), await settle([0])),
      async (drafts) => {
        expect(drafts).toEqual(newest)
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
        reconcile(false)
        expect(recoveringTexts.size).toBe(0)
      }
    )
    const hd = (r: string) => ({ environmentId: ENV, remotePageId: r })
    const mk = (t: string, r: string) =>
      asFixture<AppState>({
        browserTabsByWorktree: { w: [{ id: t }, { id: 'k' }] },
        browserPagesByWorkspace: { [t]: [{ id: 'a' }], k: [{ id: 'b' }] },
        remoteBrowserPageHandlesByPageId: { a: hd(r), b: hd('b') },
        unifiedTabsByWorktree: {},
        browserAnnotationsByPageId: {},
        browserAnnotationMarkerIdsByPageId: {}
      })
    const st = mk('t1', 'a')
    const prev = st.remoteBrowserPageHandlesByPageId
    const next = browserPagesPatch(st, mk('t2', 'a2'), ['w']).remoteBrowserPageHandlesByPageId!
    const inPlace = Object.assign(copyBrowserPageHandles(prev, ['a']), { a: hd('a3') })
    const kind = (x: typeof prev) => (
      commitBrowserPageHandleOwnership(prev, x, true),
      readRecordChanges(x, prev)?.kind
    )
    expect([kind(next), kind(inPlace)]).toEqual(['full-resync', 'addressed'])
  })
})
