import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import * as sc from '../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import {
  differentCheckoutAtPathError,
  SUBMODULE_REMOVAL_REFUSAL,
  unconfirmedCheckoutAtPathError
} from '../../shared/worktree/removal/removal'
import type { Store } from '../persistence/loading-store/store'
import * as sampling from './event-sampling'
import { validate } from './validator'

type Cap = { distinctId: string; event: string; properties: Record<string, unknown> }
type Rec = Record<string, unknown>
const fakeInstances: FakePostHog[] = []
class FakePostHog {
  optedOut = false
  captured: Cap[] = []
  constructor() {
    fakeInstances.push(this)
  }
  optOut = () => ((this.optedOut = true), Promise.resolve())
  optIn = () => ((this.optedOut = false), Promise.resolve())
  capture = (m: Cap) => void this.captured.push(m)
  on = () => () => {}
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
}

const syncMocks = vi.hoisted(() => ({
  fetchRuntimeGit: vi.fn(),
  getRuntimeGitUpstreamStatus: vi.fn(),
  pullRuntimeGit: vi.fn(),
  pushRuntimeGit: vi.fn(),
  rebaseRuntimeGitFromBase: vi.fn()
}))
vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.9.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))
vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() } }))
vi.mock('../../renderer/src/runtime/source-control/git/runtime-git-sync-client', () => syncMocks)

const [SAMPLED, UNSAMPLED, R] = [
  '00a1b2c3-4444-4555-8666-777788889999',
  'ff112233-4444-4555-8666-777788889999',
  '../../renderer/src'
]
const SAMPLED_TEL = { optedIn: true, installId: SAMPLED }
type U = unknown
type Fn = (...a: U[]) => U
type AFn = (...a: U[]) => Promise<U>
// Load renderer owners via dynamic string so tsconfig.node.json does not typecheck renderer sources.
const wo = await vi.importActual<Record<string, Fn>>(`${R}/diagnostics/telemetry/workflow-outcomes`)
const reads = await vi.importActual<Record<string, Fn>>(
  `${R}/components/editor/loading/editor-external-read-telemetry`
)
const { REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE: PAGED_UNSUP } = await vi.importActual<{
  REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE: string
}>(`${R}/runtime/files/reads/runtime-paged-file-read`)
const pause = await vi.importActual<Record<string, Fn>>(
  `${R}/components/editor/external-changes/reload-from-disk/editor-watch-pause-store`
)
const rootsMod = await vi.importActual<Record<string, AFn> & { releaseWatchRoot: Fn }>(
  `${R}/components/editor/external-changes/watching/editor-external-watch-local-roots`
)
const rmMod = await vi.importActual<{ createRemoveWorktree: (s: U, g: U, c: AFn) => AFn }>(
  `${R}/store/slices/worktrees/teardown/remove-worktree`
)
const rmBodyMod = await vi.importActual<{ createCompleteWorktreeRemoval: (s: U, g: U) => AFn }>(
  `${R}/store/slices/worktrees/teardown/remove-worktree-body`
)
const syncMod = await vi.importActual<{
  createGitRemoteSync: (s: U, g: () => Rec) => { syncBranch: AFn }
}>(`${R}/store/slices/editor/git/git-remote-sync`)
const storeMod = await vi.importActual<{ useAppStore: { setState: (p: Rec) => void } }>(
  `${R}/store/index`
)
const fixtureMod = await vi.importActual<{
  createTestStore: () => { getState: () => Rec; setState: (p: U) => void }
  seedStore: (s: U, patch: Rec) => void
}>(`${R}/store/testing/app-store-test-fixture`)

const mkSettings = (optedIn: boolean | null, installId = SAMPLED) => ({
  ...getDefaultSettings('/home'),
  telemetry: { optedIn, installId, existedBeforeTelemetryRelease: false }
})
const mkStore = (optedIn: boolean, installId = SAMPLED) => {
  let settings = mkSettings(optedIn, installId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store stub.
  const store = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: vi.fn((p: Partial<typeof settings>) => (settings = { ...settings, ...p })),
    getRepos: () => []
  } as unknown as Store
  const setOptedIn = (v: boolean) =>
    (settings = { ...settings, telemetry: { ...settings.telemetry, optedIn: v } })
  return { store, setOptedIn }
}
const gitP = (operation: string, stage: string, result: string, reason?: string) =>
  reason ? { operation, stage, result, reason } : { operation, stage, result }
const delP = (mode: string, archive: string, result: string, reason?: string) =>
  reason ? { mode, archive, result, reason } : { mode, archive, result }
const edP = (operation: string, result: string, reason?: string) =>
  reason ? { operation, result, reason } : { operation, result }

const [G, D, E] = [
  'git_remote_outcome',
  'workspace_delete_outcome',
  'editor_external_refresh_outcome'
] as const
const QUOTED_SIGNAL_CASES: [string, string, string][] = [
  ["retry exhausted, read '/repo/foo' failed with ETIMEDOUT", 'timeout', 'timeout'],
  ["read '/repo/foo' failed with ETIMEDOUT (attempt 1/3)", 'timeout', 'timeout'],
  ["read '/repo/foo' failed with ETIMEDOUT (can't connect)", 'timeout', 'timeout'],
  ["read '/repo/foo=' failed with ETIMEDOUT", 'timeout', 'timeout'],
  ['read failed: "ETIMEDOUT"', 'timeout', 'timeout'],
  ["remote: 'connection refused'", 'network', 'offline'],
  ['server said "HTTP 403"', 'permission', 'permission']
]

describe('workflow outcome schemas, slots, and sampling', () => {
  beforeEach(() => {
    vi.resetModules()
    sampling.resetEventSamplingForSession()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    ;['ORCA_TELEMETRY_DISABLED', 'DO_NOT_TRACK', 'CI', 'GITHUB_ACTIONS', 'GITLAB_CI'].forEach((v) =>
      vi.stubEnv(v, '')
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    sampling.resetEventSamplingForSession()
  })

  it('maps 39 distinct slots and enforces strict closed-enum schemas', () => {
    const slots = new Set<number>()
    for (const [ev, keys] of [
      [G, sc.GIT_OPS],
      [D, sc.DELETE_MODES],
      [E, sc.EDITOR_OPS]
    ] as const) {
      for (const k of keys) {
        for (const c of ['success', 'blocked', 'failed'] as const) {
          slots.add(sc.workflowOutcomeSlotForParts(ev, k, c)!)
        }
      }
    }
    const s = sc.workflowOutcomeSlotFromProps
    expect([
      slots.size,
      Math.min(...slots),
      Math.max(...slots),
      s(G, { operation: 'sync', result: 'success_with_stash_conflict' }),
      s(D, { mode: 'confirmed', result: 'mirror_only' }),
      s(E, { operation: 'content', result: 'unsupported' }),
      s(G, { operation: 'bad', result: 'success' }),
      s(E, { operation: 'content', result: 'blocked' }),
      sc.isWorkflowOutcomeSampledInstallId('00abc'),
      sc.isWorkflowOutcomeSampledInstallId('01abc')
    ]).toEqual([39, 0, 38, 0, 15, 27, null, null, true, false])
    const conflict = { surface: 'edit', transport: 'local', origin: 'live' }
    const valids: [Parameters<typeof validate>[0], unknown][] = [
      [G, gitP('sync', 'push', 'blocked', 'push_hook')],
      [D, delP('archive_override', 'waived', 'success')],
      [E, edP('diff', 'unsupported')],
      [E, edP('watch_lost', 'failed', 'watch_lost')],
      ['editor_external_change_conflict_shown', conflict]
    ]
    valids.forEach(([n, p]) => expect(validate(n, p).ok).toBe(true))
    const gS = sc.gitRemoteOutcomeSchema
    const dS = sc.workspaceDeleteOutcomeSchema
    const eS = sc.editorExternalRefreshOutcomeSchema
    const invalids: [{ safeParse: (v: unknown) => { success: boolean } }, unknown][] = [
      [gS, { ...gitP('push', 'push', 'success'), branch: 'main' }],
      [gS, gitP('push', 'push', 'success', 'push_hook')],
      [gS, gitP('push', 'push', 'blocked', 'network')],
      [gS, gitP('push', 'push', 'success_with_stash_conflict')],
      [dS, delP('confirmed', 'none_reported', 'failed')],
      [dS, { ...delP('confirmed', 'none_reported', 'success'), path: '/x' }],
      [eS, edP('content', 'failed', 'diff_failed')],
      [eS, edP('watch_lost', 'success')]
    ]
    invalids.forEach(([sch, p]) => expect(sch.safeParse(p).success).toBe(false))
  })

  it('samples ^00 once per class and blocks fresh slots on live opt-out and pending opt-out fence', async () => {
    const { store, setOptedIn } = mkStore(true, SAMPLED)
    const sampled = () => store.getSettings().telemetry
    const unsampled = () => mkStore(true, UNSAMPLED).store.getSettings().telemetry
    const [ok, fail1, fail2] = [
      gitP('push', 'push', 'success'),
      gitP('push', 'push', 'failed', 'network'),
      gitP('push', 'push', 'failed', 'timeout')
    ]
    const r = (p: Rec, n: number, f = sampled) => sampling.telemetryEventSampleRate(G, p, n, f)
    expect([
      r(ok, 1, unsampled),
      r(ok, 1, () => undefined),
      r({ operation: 'bad', result: 'success' }, 1),
      r(ok, 1)
    ]).toEqual([0, 0, 0, 1])
    sampling.noteTelemetryEventQueued(G, ok, 1, store)
    expect([r(ok, 2), r(fail1, 3)]).toEqual([0, 1])
    sampling.noteTelemetryEventQueued(G, fail1, 3, store)
    expect(r(fail2, 4)).toBe(0)
    sampling.resetEventSamplingForSession()
    expect(r(ok, 5)).toBe(1)

    const client = await import('./client')
    let runStart: (() => void) | undefined
    client.initTelemetry(store, (cb) => ((runStart = cb), () => {}))
    runStart?.()
    await vi.waitFor(() => expect(fakeInstances).toHaveLength(1))
    const pullOk = { operation: 'pull', stage: 'pull', result: 'success' } as const
    const delOk = { mode: 'confirmed', archive: 'none_reported', result: 'success' } as const
    const pullErr = {
      operation: 'pull',
      stage: 'pull',
      result: 'failed',
      reason: 'network'
    } as const
    const ph = fakeInstances[0]
    expect([
      client.track(G, pullOk),
      client.track(G, pullOk),
      client.track(G, pullErr),
      ph?.captured.length
    ]).toEqual([true, false, true, 2])
    expect(ph?.captured[0]?.properties).not.toHaveProperty('sample_rate')
    // Live opt-out on an active initialized client (SDK still opted in) blocks a fresh slot.
    setOptedIn(false)
    expect([ph?.optedOut, client.track(D, delOk)]).toEqual([false, false])
    // Pending opt-out fence blocks a fresh slot while persisted consent is still true.
    setOptedIn(true)
    const pendingOptOut = client.setOptIn('settings', false)
    expect(client.track(D, delOk)).toBe(false)
    await pendingOptOut
    expect([
      fakeInstances[0]?.captured.some((c) => c.event === D),
      client.track(E, { operation: 'content', result: 'success' })
    ]).toEqual([false, false])
    await client.shutdownTelemetry()
  })
})

describe('raw classification and workflow outcome owners', () => {
  const tracked: { name: string; props: Rec }[] = []
  let watchMock: ReturnType<typeof vi.fn>
  const trackSpy = () =>
    vi.fn((name: string, props: Rec) => (tracked.push({ name, props }), Promise.resolve(true)))

  const resetOwners = () => {
    wo.__resetWorkflowOutcomeTelemetryForTests()
    pause.__resetLocalWatchPauseStoreForTests()
  }
  beforeEach(() => {
    tracked.length = 0
    resetOwners()
    storeMod.useAppStore.setState({ settings: mkSettings(true, SAMPLED) })
    watchMock = vi.fn()
    const fs = { watchWorktree: watchMock, unwatchWorktree: vi.fn(async () => undefined) }
    vi.stubGlobal('window', { api: { telemetryTrack: trackSpy(), fs } })
  })
  afterEach(() => (vi.unstubAllGlobals(), vi.clearAllMocks(), resetOwners()))

  it('classifies raw Git stops, records sync, and skips unsampled installs', async () => {
    const [lc, ut, mc] = [
      'local changes to the following files would be overwritten:',
      'untracked working tree files would be overwritten by merge:',
      'CONFLICT (content): Merge conflict\nAutomatic merge failed'
    ]
    const rawStops: [string, string, string, string][] = [
      ['pull', 'pull', 'fatal: Not possible to fast-forward, aborting.', 'ff_only'],
      ['push', 'push', 'failed to push\nhusky - pre-push script failed (code 1)', 'push_hook'],
      ['pull', 'pull', lc, 'local_changes'],
      ['pull', 'pull', ut, 'untracked_files'],
      ['sync', 'pull', mc, 'merge_conflict']
    ]
    const classify = (op: string, st: string, msg: string) =>
      wo.classifyGitRemoteOutcomeError(op, st, new Error(msg))
    expect(rawStops.map(([op, st, msg]) => classify(op, st, msg))).toEqual(
      rawStops.map(([, , , reason]) => ({ result: 'blocked', reason }))
    )
    const u = "fatal: unable to access 'https://github.com/o/r.git/': "
    const u403 = "fatal: unable to access 'https://example.org/o/issue-403.git/': "
    const gitCases: [string, string][] = [
      [`${u}The requested URL returned error: 403`, 'permission'],
      [`${u403}The requested URL returned error: 403`, 'permission'],
      [`${u}Could not resolve host: github.com`, 'network'],
      [`${u403}Could not resolve host: example.org`, 'network'],
      [`${u403}Failed to connect to example.org port 443: Connection refused`, 'network'],
      ...QUOTED_SIGNAL_CASES.map(([m, g]): [string, string] => [m, g])
    ]
    expect(gitCases.map(([m]) => classify('push', 'push', m))).toEqual(
      gitCases.map(([, reason]) => ({ result: 'failed', reason }))
    )
    const st = {
      settings: mkSettings(true, SAMPLED),
      beginRemoteOperation: () => () => {},
      setUpstreamStatus: vi.fn(),
      fetchUpstreamStatus: vi.fn(async () => null),
      worktreesByRepo: {},
      detectedWorktreesByRepo: {}
    }
    const up = (behind: number) => ({ hasUpstream: true, upstreamName: 'o/m', ahead: 0, behind })
    syncMocks.fetchRuntimeGit.mockResolvedValue(undefined)
    syncMocks.getRuntimeGitUpstreamStatus.mockResolvedValueOnce(up(1)).mockResolvedValueOnce(up(0))
    syncMocks.pullRuntimeGit.mockResolvedValue({ autostashConflict: false })
    await syncMod
      .createGitRemoteSync(vi.fn(), () => st)
      .syncBranch('wt-1', '/repo', undefined, undefined, { runtimeTarget: { kind: 'local' } })
    wo.recordGitRemoteError(SAMPLED_TEL, 'sync', 'push', new Error('Could not resolve host'))
    expect(tracked.map((e) => e.props)).toEqual([
      gitP('sync', 'pull', 'success'),
      gitP('sync', 'push', 'failed', 'network')
    ])
    tracked.length = 0
    wo.__resetWorkflowOutcomeTelemetryForTests()
    wo.recordGitRemote({ optedIn: true, installId: UNSAMPLED }, 'push', 'push', 'success')
    expect(tracked).toHaveLength(0)
  })

  it('classifies wrapped checkout refusals as blocked, records archive waiver, and proves real lost-reply recovery', async () => {
    const waive = { archiveHookOverride: { outcome: 'exited', exitCode: 1, output: '' } }
    expect(wo.resolveArchiveDisposition(waive, true)).toBe('waived')

    const [repoId, worktreeId] = ['repo1', 'repo1::/wt']
    const store = fixtureMod.createTestStore()
    const row = {
      id: worktreeId,
      repoId,
      path: '/wt',
      head: 'abc',
      branch: 'refs/heads/feat',
      isBare: false,
      isMainWorktree: false,
      displayName: 'feat',
      hostId: 'local'
    }
    const fetchWorktrees = vi.fn(
      async () => (store.setState({ worktreesByRepo: { [repoId]: [] } }), true)
    )
    const noop = vi.fn(async () => undefined)
    fixtureMod.seedStore(store, {
      settings: mkSettings(true, SAMPLED),
      repos: [{ id: repoId, path: '/repo1', displayName: 'repo1', badgeColor: '', addedAt: 0 }],
      worktreesByRepo: { [repoId]: [row] },
      fetchWorktrees,
      deleteManagedBrowserSessionProfile: noop,
      shutdownWorktreeBrowsers: noop,
      shutdownWorktreeTerminals: noop
    })
    const target = { id: worktreeId, executionHostId: 'local' }
    const noHooks = { status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false }
    const stubRm = (remove: () => Promise<U>) => {
      const api = {
        telemetryTrack: trackSpy(),
        worktrees: { remove: vi.fn(remove) },
        hooks: { check: vi.fn(async () => noHooks) },
        ephemeralVm: { listRuntimes: vi.fn(async () => []) }
      }
      vi.stubGlobal('window', { api })
    }
    stubRm(() => Promise.reject(new Error('Request timed out')))
    const complete = rmBodyMod.createCompleteWorktreeRemoval(store.setState, store.getState)
    const runRm = (fn = complete, opts?: Rec) =>
      rmMod.createRemoveWorktree(store.setState, store.getState, fn)(target, false, opts)
    expect([await runRm(), fetchWorktrees.mock.calls.length]).toEqual([{ ok: true }, 1])
    await vi.waitFor(() => expect(tracked).toHaveLength(1))
    expect(tracked[0]?.props).toEqual(delP('confirmed', 'none_reported', 'success'))

    store.setState({ worktreesByRepo: { [repoId]: [row] }, deleteStateByWorktreeId: {} })
    const wrapIpc = (e: Error) =>
      new Error(`Error invoking remote method 'worktrees:remove': Error: ${e.message}`)
    const fail = (err: Error, opts?: Rec) => runRm(() => Promise.reject(err), opts)
    await fail(wrapIpc(differentCheckoutAtPathError('/wt')))
    await fail(wrapIpc(unconfirmedCheckoutAtPathError('/wt')), { allowUnverifiedPtyStop: true })
    await fail(new Error(SUBMODULE_REMOVAL_REFUSAL), { allowFailedArchiveHook: true })
    // Teardown failure after removal preserves archive disposition from removalResult.
    store.setState({
      worktreesByRepo: { [repoId]: [row] },
      deleteStateByWorktreeId: {},
      shutdownWorktreeTerminals: vi.fn(() => Promise.reject(new Error('terminal teardown boom')))
    })
    stubRm(async () => ({ ok: true, archiveHookRan: true }))
    await runRm()
    await vi.waitFor(() => expect(tracked).toHaveLength(5))
    expect(tracked.slice(1).map((e) => e.props)).toEqual([
      delP('confirmed', 'none_reported', 'blocked', 'checkout_replaced'),
      delP('force_override', 'none_reported', 'blocked', 'checkout_unconfirmed'),
      delP('archive_override', 'none_reported', 'blocked', 'submodule_guard'),
      delP('confirmed', 'ran', 'failed', 'local_cleanup')
    ])
  })

  it('classifies unsupported reads, protects missing/sibling-dirty tabs, and proves watch supersession + disarm', async () => {
    const resetTracked = () => ((tracked.length = 0), wo.__resetWorkflowOutcomeTelemetryForTests())
    const s = mkSettings(true, SAMPLED)
    const [clean, missing, opts] = [
      { openFiles: [{ id: 'f1', isDirty: false }], settings: s },
      { openFiles: [], settings: s },
      { externalEventGeneration: 1 }
    ]
    const siblingDirty = {
      openFiles: [
        { id: 'f1', isDirty: false },
        { id: 'f2', isDirty: true }
      ],
      editorBufferIdOf: { f1: 'b', f2: 'b' },
      editorBufferViews: { b: ['f1', 'f2'] },
      settings: s
    }
    const fileOk = { content: 'a', isBinary: false }
    const diffOk = { kind: 'text', originalContent: 'a', modifiedContent: 'b' }
    const [onOk, onErr] = [reads.observeExternalReadSuccess, reads.observeExternalReadError]
    onOk('content', undefined, clean, 'f1', fileOk)
    onOk('content', opts, missing, 'f1', fileOk)
    onOk('diff', opts, missing, 'f1', diffOk)
    onOk('content', opts, siblingDirty, 'f1', fileOk)
    onErr('content', opts, siblingDirty, 'f1', new Error('ENOENT'))
    expect(tracked).toHaveLength(0)
    const props = () => tracked.map((e) => e.props)
    onOk('diff', opts, clean, 'f1', { kind: 'binary', tooLarge: true, tooLargeForConnection: true })
    onOk('diff', opts, clean, 'f1', diffOk)
    onErr('content', opts, clean, 'f1', new Error(PAGED_UNSUP))
    onOk('content', opts, clean, 'f1', fileOk)
    expect(props()).toEqual([edP('diff', 'unsupported'), edP('content', 'unsupported')])
    resetTracked()
    onOk('diff', opts, clean, 'f1', { kind: 'binary', isImage: true })
    expect(props()).toEqual([edP('diff', 'success')])
    const rpcPath = '/repo/remote runtime connection closed.txt'
    const readCases: [string, string, string?][] = [
      ["ENOENT: no such file or directory, open '/repo/timeout.txt'", 'missing'],
      ["ENOTDIR: not a directory, readlink '/dev/null/timeout.txt'", 'read_failed'],
      ["EACCES: permission denied, open '/repo/timeout.txt'", 'permission'],
      ['EACCES: permission denied, open "/repo/enoent.txt"', 'permission'],
      ["EACCES: permission denied, open 'C:\\repo\\timeout.txt'", 'permission'],
      ["EIO: open '/repo/timeout.txt", 'read_failed'],
      ["EIO: i/o error, read '/repo/O'Brien/timeout.txt'", 'read_failed'],
      ["read '/repo/timeout.txt' failed: EACCES", 'permission', '/repo/timeout.txt'],
      ['Failed to read /repo/timeout.txt', 'read_failed', '/repo/timeout.txt'],
      ['Failed to read C:/repo/timeout.txt', 'read_failed', 'C:\\repo\\timeout.txt'],
      [`Failed to read ${rpcPath}`, 'read_failed', rpcPath],
      ['remote runtime connection closed', 'offline'],
      ["ETIMEDOUT: connection timed out, read '/repo/foo.txt'", 'timeout'],
      ['read ECONNRESET', 'offline'],
      ...QUOTED_SIGNAL_CASES.map(([m, , ed]): [string, string] => [m, ed])
    ]
    for (const [msg, reason, path] of readCases) {
      resetTracked()
      onErr('content', opts, clean, 'f1', new Error(msg), undefined, path)
      expect(props()).toEqual([edP('content', 'failed', reason)])
    }

    resetTracked()
    const roots = new Map<string, unknown>()
    const rootTarget = { worktreePath: '/repo', connectionId: undefined }
    const sendPause = (paused: boolean) =>
      pause.applyLocalWatchPausedPayload({ worktreePath: '/repo', paused })
    const p1 = Promise.withResolvers<string>()
    watchMock.mockReturnValueOnce(p1.promise)
    const releasedAcquire = rootsMod.acquireWatchRoot(roots, rootTarget, vi.fn())
    rootsMod.releaseWatchRoot(roots, rootTarget)
    p1.resolve('watching')
    await releasedAcquire
    sendPause(true)
    expect(tracked).toHaveLength(0)
    watchMock.mockResolvedValueOnce('deferred').mockResolvedValueOnce('watching')
    await rootsMod.acquireWatchRoot(roots, rootTarget, vi.fn())
    sendPause(true)
    sendPause(false)
    await rootsMod.refreshDeferredWatchRoot(roots, rootTarget, vi.fn())
    const p2 = Promise.withResolvers<string>()
    watchMock.mockReturnValueOnce(p2.promise)
    const reval = rootsMod.revalidateWatchRoot(roots, rootTarget, vi.fn())
    sendPause(true)
    expect(tracked.map((e) => e.props)).toEqual([edP('watch_install', 'success')])
    p2.resolve('watching')
    await reval
    sendPause(false)
    sendPause(true)
    rootsMod.releaseWatchRoot(roots, rootTarget)
    expect(tracked.map((e) => e.props)).toEqual([
      edP('watch_install', 'success'),
      edP('watch_lost', 'failed', 'watch_lost')
    ])
  })
})
