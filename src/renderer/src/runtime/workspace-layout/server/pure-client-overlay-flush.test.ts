import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppState } from '@/store/types'
import {
  isColdStartFrozenPureClientEnv,
  isPureClientPartitionFrozenHost,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  createPureClientFreezeController,
  onOverlayBackendConnection
} from './pure-client-freeze-controller'
import { createServerStreamReconciler } from './server-layout-stream-policy'
import { installFrozenPureClientOverlayOwner } from './pure-client-overlay-flush'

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

const clearEnvs = () => [ENV, OTHER].forEach((id) => setPureClientPartitionFrozen(id, false))

describe('installFrozenPureClientOverlayOwner', () => {
  afterEach(() => {
    clearEnvs()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('persists edits, discards, remounts, and unfreeze races', async () => {
    vi.useFakeTimers()
    type Ev = { environmentId: string; frozen: boolean }
    const patches: PureClientDesktopOverlayPatch[] = []
    const ls = new Set<(e: Ev) => void>()
    let [accept, frozenList] = [true, [ENV]]
    const api = {
      get: async () => getDefaultWorkspaceSession(),
      listPureClientFrozen: async () => frozenList,
      savePureClientDesktopOverlay: async (_e: string, p: PureClientDesktopOverlayPatch) => (
        patches.push(p),
        accept
      ),
      onPureClientFrozenChanged: (cb: (e: Ev) => void) => (ls.add(cb), () => ls.delete(cb))
    }
    vi.stubGlobal('window', { api: { session: api } })
    const [store, file] = [createTestStore(), fileOf(FP, ENV)]
    const base = store.getInitialState()
    const g = [{ id: 'g-1', worktreeId: WS, activeTabId: FP, tabOrder: [FP] }]
    const seed = (d: string, h = true): AppState => ({
      ...base,
      workspaceSessionReady: true,
      hydrationSucceeded: h,
      groupsByWorktree: { [WS]: g },
      openFiles: [file],
      editorDrafts: { [FP]: d }
    })
    const emit = (frozen: boolean) => ls.forEach((cb) => cb({ environmentId: ENV, frozen }))
    const tick = (ms = 600) => vi.advanceTimersByTimeAsync(ms)
    const draft = () => patches.at(-1)?.draftsSet?.[KEY]?.dirtyDraftContent
    const cold = async (next: AppState) => {
      patches.length = 0
      store.setState(base, true)
      await fetchWorkspaceSessionWithRuntimeHostOwners(api, [])
      store.setState(next)
    }
    store.setState(seed('init'))
    let stop = installFrozenPureClientOverlayOwner(store)
    const ctrl = createPureClientFreezeController(ENV, store.getState)
    try {
      await tick(Math.ceil(performance.now()) + 20_000)
      ctrl.settle(true, false)
      patches.length = 0
      ctrl.close(true)
      ctrl.unfreeze(false)
      store.getState().setEditorDraft(FP, 'after')
      await tick()
      expect([isPureClientPartitionFrozenHost(HOST), draft()]).toEqual([true, 'after'])
      expect(patches.at(-1)?.workspacesGone).toBeUndefined()
      emit(false)
      let res!: (envs: string[]) => void
      const list = () => new Promise<string[]>((r) => (res = r))
      const race = fetchWorkspaceSessionWithRuntimeHostOwners(
        { ...api, listPureClientFrozen: list },
        []
      )
      await Promise.resolve()
      emit(false)
      res([ENV])
      await race
      expect(isPureClientPartitionFrozenHost(HOST)).toBe(false)
      frozenList = [ENV, OTHER]
      const openFiles = [file, fileOf('/b', OTHER), fileOf('/l')]
      const drafts = { [FP]: 'A', '/b': 'X', '/l': 'L0' }
      await cold({ ...seed('A', false), openFiles, editorDrafts: drafts })
      store.getState().setEditorDraft('/l', 'L1')
      store.setState({ hydrationSucceeded: true })
      await tick(1_000)
      expect([isColdStartFrozenPureClientEnv(ENV), vi.getTimerCount()]).toEqual([true, 0])
      expect(patches).toEqual([])
      store.getState().setEditorDraft(FP, 'B')
      stop()
      stop = installFrozenPureClientOverlayOwner(store)
      await tick()
      expect([patches.length, draft()]).toEqual([1, 'B'])
      clearEnvs()
      for (const kind of ['pre', 'post', 'unfreeze'] as const) {
        if (kind === 'pre') {
          await cold(seed('A', false))
        } else {
          store.setState(seed('A'))
          await tick()
          accept = false
        }
        store.getState().clearEditorDraft(FP)
        store.getState().markFileDirty(FP, false)
        store.setState({ openFiles: [] })
        stop()
        if (kind === 'unfreeze') {
          clearEnvs()
          setPureClientPartitionFrozen(ENV, true)
        }
        accept = true
        patches.length = 0
        stop = installFrozenPureClientOverlayOwner(store)
        void (kind === 'pre' && store.setState({ hydrationSucceeded: true }))
        await tick()
        const bad = patches.some((p) => p.draftsRemove || p.draftsEnded)
        const got = kind === 'unfreeze' ? bad : patches.at(-1)
        expect(got).toEqual(kind === 'unfreeze' ? false : expect.objectContaining(ENDED))
      }
    } finally {
      stop()
    }
  })

  it('orders cross-remount failures, discard races, and genuine unfreeze boundaries', async () => {
    vi.useFakeTimers()
    type P = PureClientDesktopOverlayPatch
    const [sent, deferred]: [P[], { res: (v: boolean) => void; rej: (e: Error) => void }[]] = [
      [],
      []
    ]
    let defer = false
    const save = (_e: string, p: P) => (
      sent.push(p),
      defer
        ? new Promise<boolean>((res, rej) => void deferred.push({ res, rej }))
        : Promise.resolve(true)
    )
    vi.stubGlobal('window', {
      api: {
        ssh: { onBackendConnectionChanged: () => {} },
        session: { savePureClientDesktopOverlay: save, setPureClientFrozen: () => true }
      }
    })
    const [store, file] = [createTestStore(), fileOf(FP, ENV)]
    const [base, g] = [
      store.getInitialState(),
      [{ id: 'g-1', worktreeId: WS, activeTabId: FP, tabOrder: [FP] }]
    ]
    const leave = () => store.setState({ openFiles: [], editorDrafts: {} })
    const tick = () => vi.advanceTimersByTimeAsync(500)
    const run = async (
      body: (
        ctrl: ReturnType<typeof createPureClientFreezeController>,
        remount: () => void
      ) => Promise<(() => void) | void>
    ) => {
      void (clearEnvs(), (deferred.length = 0), (sent.length = 0), (defer = false))
      store.setState(
        {
          ...base,
          workspaceSessionReady: true,
          hydrationSucceeded: true,
          groupsByWorktree: { [WS]: g },
          openFiles: [file],
          editorDrafts: { [FP]: 'init' }
        },
        true
      )
      setPureClientPartitionFrozen(ENV, true, { coldStart: true })
      let stop = installFrozenPureClientOverlayOwner(store)
      const ctrl = createPureClientFreezeController(ENV, store.getState)
      ctrl.settle(true, false)
      await Promise.resolve()
      try {
        const afterClose = await body(ctrl, () => {
          stop()
          stop = installFrozenPureClientOverlayOwner(store)
        })
        void ((defer = false), onOverlayBackendConnection(false, store.getState), ctrl.close(true))
        afterClose?.()
        const blk = { snapshot: { verification: 'blocked' as const, retired: false } }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal reconciler fixture
        const [st, envs] = [new Map([[ENV, blk]]) as never, [{ id: ENV }] as never]
        const noop = () => ({ close: () => {}, gated: () => new Set<string>() })
        createServerStreamReconciler(() => st, noop).reconcile(envs, st)
        void ((sent.length = 0), onOverlayBackendConnection(true, store.getState))
        await Promise.resolve()
        return sent.map((p) => p.draftsSet?.[KEY])
      } finally {
        stop()
      }
    }
    const newest = [expect.objectContaining({ dirtyDraftContent: 'newest', startedHere: true })]
    for (const newFirst of [true, false]) {
      const got = await run(async (_c, remount) => {
        void ((defer = true), store.getState().setEditorDraft(FP, 'older'))
        await tick()
        void (
          leave(),
          remount(),
          store.setState({ openFiles: [file], editorDrafts: { [FP]: 'newest' } })
        )
        await tick()
        leave()
        const [a, b] = newFirst ? [deferred[1]!, deferred[0]!] : [deferred[0]!, deferred[1]!]
        void (a.rej(new Error('1')), await Promise.resolve(), b.rej(new Error('2')))
        await Promise.resolve()
      })
      expect(got).toEqual(newest)
    }
    expect(
      await run(async () => {
        defer = true
        void (store.getState().clearEditorDraft(FP), store.getState().markFileDirty(FP, false))
        void (
          store.getState().markFileDirty(FP, true),
          store.getState().setEditorDraft(FP, 'newest')
        )
        await tick()
        leave()
        deferred[1]!.rej(new Error('set2'))
        await Promise.resolve()
        deferred[0]!.rej(new Error('end1'))
        await Promise.resolve()
      })
    ).toEqual(newest)
    expect(
      await run(async () => {
        void ((defer = true), store.getState().setEditorDraft(FP, 'older'))
        await tick()
        void (
          store.getState().clearEditorDraft(FP),
          store.getState().markFileDirty(FP, false),
          leave()
        )
        deferred[1]!.res(true)
        await Promise.resolve()
        deferred[0]!.rej(new Error('set1'))
        await Promise.resolve()
      })
    ).toEqual([])
    for (const afterClose of [false, true]) {
      expect(
        await run(async () => {
          void ((defer = true), store.getState().setEditorDraft(FP, 'older'))
          await tick()
          void (leave(), !afterClose && setPureClientPartitionFrozen(ENV, false))
          deferred[0]!.rej(new Error('lost'))
          await Promise.resolve()
          return afterClose ? () => setPureClientPartitionFrozen(ENV, false) : undefined
        })
      ).toEqual([])
    }
  })
})
