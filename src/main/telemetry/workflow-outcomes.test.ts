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

const SAMPLED = '00a1b2c3-4444-4555-8666-777788889999'
const UNSAMPLED = 'ff112233-4444-4555-8666-777788889999'
const SAMPLED_TEL = { optedIn: true, installId: SAMPLED }
const R = '../../renderer/src'
const load = <T>(rel: string) => vi.importActual<T>(`${R}/${rel}`)
type U = unknown
type PRec = Promise<Rec>
// Load renderer owners via dynamic string so tsconfig.node.json does not typecheck renderer sources.
const wo = await load<{
  __resetWorkflowOutcomeTelemetryForTests: () => void
  resolveArchiveDisposition: (r: U, w: boolean) => string
  classifyGitRemoteOutcomeError: (op: string, st: string, err: U) => Rec
  recordGitRemote: (t: U, op: string, st: string, res: string) => void
  recordGitRemoteError: (t: U, op: string, st: string, err: U) => void
}>('diagnostics/telemetry/workflow-outcomes')
const reads = await load<{
  observeExternalReadSuccess: (op: string, o: U, s: U, id: string, r: U) => void
  observeExternalReadError: (op: string, o: U, s: U, id: string, e: U) => void
}>('components/editor/loading/editor-panel-file-reads')
const { REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE: PAGED_UNSUP } = await load<{
  REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE: string
}>('runtime/files/reads/runtime-paged-file-read')
const pause = await load<{
  __resetLocalWatchPauseStoreForTests: () => void
  applyLocalWatchPausedPayload: (p: { worktreePath: string; paused: boolean }) => void
}>('components/editor/external-changes/reload-from-disk/editor-watch-pause-store')
type WFn = (r: Map<string, U>, t: U, cb: (e: U) => void) => Promise<void>
const rootsMod = await load<{
  acquireWatchRoot: WFn
  refreshDeferredWatchRoot: WFn
  revalidateWatchRoot: WFn
  releaseWatchRoot: (r: Map<string, U>, t: U) => void
}>('components/editor/external-changes/watching/editor-external-watch-local-roots')
type Rm = (t: { id: string; executionHostId: string | null }, f?: boolean, o?: Rec) => Promise<U>
const rmMod = await load<{ createRemoveWorktree: (s: U, g: U, c: (a: Rec) => PRec) => Rm }>(
  'store/slices/worktrees/teardown/remove-worktree'
)
const rmBodyMod = await load<{ createCompleteWorktreeRemoval: (s: U, g: U) => (a: Rec) => PRec }>(
  'store/slices/worktrees/teardown/remove-worktree-body'
)
const syncMod = await load<{
  createGitRemoteSync: (s: U, g: () => Rec) => { syncBranch: (...a: U[]) => Promise<void> }
}>('store/slices/editor/git/git-remote-sync')
const storeMod = await load<{ useAppStore: { setState: (p: Rec) => void } }>('store/index')
const fixtureMod = await load<{
  createTestStore: () => { getState: () => Rec; setState: (p: U) => void }
  seedStore: (s: U, patch: Rec) => void
}>('store/testing/app-store-test-fixture')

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
  return {
    store,
    setOptedIn: (v: boolean) => {
      settings = { ...settings, telemetry: { ...settings.telemetry, optedIn: v } }
    }
  }
}
const gitP = (operation: string, stage: string, result: string, reason?: string) =>
  reason ? { operation, stage, result, reason } : { operation, stage, result }
const delP = (mode: string, archive: string, result: string, reason?: string) =>
  reason ? { mode, archive, result, reason } : { mode, archive, result }
const edP = (operation: string, result: string, reason?: string) =>
  reason ? { operation, result, reason } : { operation, result }

describe('workflow outcome schemas, slots, and sampling', () => {
  beforeEach(() => {
    vi.resetModules()
    sampling.resetEventSamplingForSession()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    const envs = ['ORCA_TELEMETRY_DISABLED', 'DO_NOT_TRACK', 'CI', 'GITHUB_ACTIONS', 'GITLAB_CI']
    envs.forEach((v) => vi.stubEnv(v, ''))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    sampling.resetEventSamplingForSession()
  })

  it('maps 39 distinct slots and enforces strict closed-enum schemas', () => {
    const slots = new Set<number>()
    const groups: [sc.WorkflowOutcomeEventName, readonly string[]][] = [
      ['git_remote_outcome', sc.GIT_OPS],
      ['workspace_delete_outcome', sc.DELETE_MODES],
      ['editor_external_refresh_outcome', sc.EDITOR_OPS]
    ]
    for (const [ev, keys] of groups) {
      for (const k of keys) {
        for (const c of ['success', 'blocked', 'failed'] as const) {
          slots.add(sc.workflowOutcomeSlotForParts(ev, k, c)!)
        }
      }
    }
    expect([slots.size, Math.min(...slots), Math.max(...slots)]).toEqual([39, 0, 38])
    const slotOf = sc.workflowOutcomeSlotFromProps
    expect([
      slotOf('git_remote_outcome', { operation: 'sync', result: 'success_with_stash_conflict' }),
      slotOf('workspace_delete_outcome', { mode: 'confirmed', result: 'mirror_only' }),
      slotOf('editor_external_refresh_outcome', { operation: 'content', result: 'unsupported' }),
      slotOf('git_remote_outcome', { operation: 'bad', result: 'success' }),
      slotOf('editor_external_refresh_outcome', { operation: 'content', result: 'blocked' }),
      sc.isWorkflowOutcomeSampledInstallId('00abc'),
      sc.isWorkflowOutcomeSampledInstallId('01abc')
    ]).toEqual([0, 15, 27, null, null, true, false])

    const ok = (n: Parameters<typeof validate>[0], p: unknown) =>
      expect(validate(n, p).ok).toBe(true)
    ok('git_remote_outcome', gitP('sync', 'push', 'blocked', 'push_hook'))
    ok('workspace_delete_outcome', delP('archive_override', 'waived', 'success'))
    ok('editor_external_refresh_outcome', edP('diff', 'unsupported'))
    ok('editor_external_refresh_outcome', edP('watch_lost', 'failed', 'watch_lost'))
    ok('editor_external_change_conflict_shown', {
      surface: 'edit',
      transport: 'local',
      origin: 'live'
    })

    const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, p: unknown) =>
      expect(s.safeParse(p).success).toBe(false)
    bad(sc.gitRemoteOutcomeSchema, { ...gitP('push', 'push', 'success'), branch: 'main' })
    bad(sc.gitRemoteOutcomeSchema, gitP('push', 'push', 'success', 'push_hook'))
    bad(sc.gitRemoteOutcomeSchema, gitP('push', 'push', 'blocked', 'network'))
    bad(sc.gitRemoteOutcomeSchema, gitP('push', 'push', 'success_with_stash_conflict'))
    bad(sc.workspaceDeleteOutcomeSchema, delP('confirmed', 'none_reported', 'failed'))
    bad(sc.workspaceDeleteOutcomeSchema, {
      ...delP('confirmed', 'none_reported', 'success'),
      path: '/x'
    })
    bad(sc.editorExternalRefreshOutcomeSchema, edP('content', 'failed', 'diff_failed'))
    bad(sc.editorExternalRefreshOutcomeSchema, edP('watch_lost', 'success'))
  })

  it('samples ^00 once per class and blocks fresh slots on live opt-out and pending opt-out fence', async () => {
    const { store, setOptedIn } = mkStore(true, SAMPLED)
    const sampled = () => store.getSettings().telemetry
    const unsampled = () => mkStore(true, UNSAMPLED).store.getSettings().telemetry
    const ok = gitP('push', 'push', 'success')
    const fail1 = gitP('push', 'push', 'failed', 'network')
    const fail2 = gitP('push', 'push', 'failed', 'timeout')
    const rate = sampling.telemetryEventSampleRate

    expect([
      rate('git_remote_outcome', ok, 1, unsampled),
      rate('git_remote_outcome', ok, 1, () => undefined),
      rate('git_remote_outcome', { operation: 'bad', result: 'success' }, 1, sampled),
      rate('git_remote_outcome', ok, 1, sampled)
    ]).toEqual([0, 0, 0, 1])
    sampling.noteTelemetryEventQueued('git_remote_outcome', ok, 1, store)
    expect([
      rate('git_remote_outcome', ok, 2, sampled),
      rate('git_remote_outcome', fail1, 3, sampled)
    ]).toEqual([0, 1])
    sampling.noteTelemetryEventQueued('git_remote_outcome', fail1, 3, store)
    expect(rate('git_remote_outcome', fail2, 4, sampled)).toBe(0)
    sampling.resetEventSamplingForSession()
    expect(rate('git_remote_outcome', ok, 5, sampled)).toBe(1)

    const client = await import('./client')
    let runStart: (() => void) | undefined
    client.initTelemetry(store, (cb) => ((runStart = cb), () => {}))
    runStart?.()
    await vi.waitFor(() => expect(fakeInstances).toHaveLength(1))
    const pullOk = { operation: 'pull', stage: 'pull', result: 'success' } as const
    const pullErr = {
      operation: 'pull',
      stage: 'pull',
      result: 'failed',
      reason: 'network'
    } as const
    const delOk = { mode: 'confirmed', archive: 'none_reported', result: 'success' } as const
    expect([
      client.track('git_remote_outcome', pullOk),
      client.track('git_remote_outcome', pullOk),
      client.track('git_remote_outcome', pullErr)
    ]).toEqual([true, false, true])
    expect(fakeInstances[0]?.captured).toHaveLength(2)
    expect(fakeInstances[0]?.captured[0]?.properties).not.toHaveProperty('sample_rate')

    // Live opt-out on an active initialized client (SDK still opted in) blocks a fresh slot.
    setOptedIn(false)
    expect(fakeInstances[0]?.optedOut).toBe(false)
    expect(client.track('workspace_delete_outcome', delOk)).toBe(false)

    // Pending opt-out fence blocks a fresh slot while persisted consent is still true.
    setOptedIn(true)
    const pendingOptOut = client.setOptIn('settings', false)
    expect(client.track('workspace_delete_outcome', delOk)).toBe(false)
    await pendingOptOut
    const sawDel = fakeInstances[0]?.captured.some((c) => c.event === 'workspace_delete_outcome')
    expect(sawDel).toBe(false)
    expect(
      client.track('editor_external_refresh_outcome', { operation: 'content', result: 'success' })
    ).toBe(false)
    await client.shutdownTelemetry()
  })
})

describe('raw classification and workflow outcome owners', () => {
  const tracked: { name: string; props: Rec }[] = []
  let watchMock: ReturnType<typeof vi.fn>
  const trackSpy = () =>
    vi.fn((name: string, props: Rec) => (tracked.push({ name, props }), Promise.resolve(true)))

  beforeEach(() => {
    tracked.length = 0
    wo.__resetWorkflowOutcomeTelemetryForTests()
    pause.__resetLocalWatchPauseStoreForTests()
    storeMod.useAppStore.setState({ settings: mkSettings(true, SAMPLED) })
    watchMock = vi.fn()
    const unwatch = vi.fn(() => Promise.resolve(undefined))
    vi.stubGlobal('window', {
      api: {
        telemetryTrack: trackSpy(),
        fs: { watchWorktree: watchMock, unwatchWorktree: unwatch }
      }
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    wo.__resetWorkflowOutcomeTelemetryForTests()
    pause.__resetLocalWatchPauseStoreForTests()
  })

  it('classifies raw Git stops, records sync, and skips unsampled installs', async () => {
    const rawStops: [string, string, string, string][] = [
      ['pull', 'pull', 'fatal: Not possible to fast-forward, aborting.', 'ff_only'],
      ['push', 'push', 'failed to push\nhusky - pre-push script failed (code 1)', 'push_hook'],
      [
        'pull',
        'pull',
        'local changes to the following files would be overwritten:',
        'local_changes'
      ],
      [
        'pull',
        'pull',
        'untracked working tree files would be overwritten by merge:',
        'untracked_files'
      ],
      [
        'sync',
        'pull',
        'CONFLICT (content): Merge conflict\nAutomatic merge failed',
        'merge_conflict'
      ]
    ]
    for (const [op, st, msg, reason] of rawStops) {
      expect(wo.classifyGitRemoteOutcomeError(op, st, new Error(msg))).toEqual({
        result: 'blocked',
        reason
      })
    }

    const st = {
      settings: mkSettings(true, SAMPLED),
      beginRemoteOperation: () => () => {},
      setUpstreamStatus: vi.fn(),
      fetchUpstreamStatus: vi.fn(async () => null),
      worktreesByRepo: {},
      detectedWorktreesByRepo: {}
    }
    const up = (behind: number) => ({
      hasUpstream: true,
      upstreamName: 'origin/main',
      ahead: 0,
      behind
    })
    syncMocks.fetchRuntimeGit.mockResolvedValue(undefined)
    syncMocks.getRuntimeGitUpstreamStatus.mockResolvedValueOnce(up(1)).mockResolvedValueOnce(up(0))
    syncMocks.pullRuntimeGit.mockResolvedValue({ autostashConflict: false })

    const syncer = syncMod.createGitRemoteSync(vi.fn(), () => st)
    await syncer.syncBranch('wt-1', '/repo', undefined, undefined, {
      runtimeTarget: { kind: 'local' }
    })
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
    vi.stubGlobal('window', {
      api: {
        telemetryTrack: trackSpy(),
        worktrees: {
          remove: vi.fn(async () => {
            throw new Error('Request timed out')
          })
        },
        hooks: { check: vi.fn(async () => noHooks) },
        ephemeralVm: { listRuntimes: vi.fn(async () => []) }
      }
    })
    const complete = rmBodyMod.createCompleteWorktreeRemoval(store.setState, store.getState)
    expect(
      await rmMod.createRemoveWorktree(store.setState, store.getState, complete)(target, false)
    ).toEqual({ ok: true })
    expect(fetchWorktrees).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(tracked).toHaveLength(1))
    expect(tracked[0]?.props).toEqual(delP('confirmed', 'none_reported', 'success'))

    store.setState({ worktreesByRepo: { [repoId]: [row] }, deleteStateByWorktreeId: {} })
    const wrapIpc = (e: Error) =>
      new Error(`Error invoking remote method 'worktrees:remove': Error: ${e.message}`)
    const runFail = (err: Error, opts?: Rec) =>
      rmMod.createRemoveWorktree(store.setState, store.getState, async () => {
        throw err
      })(target, false, opts)
    await runFail(wrapIpc(differentCheckoutAtPathError('/wt')))
    await runFail(wrapIpc(unconfirmedCheckoutAtPathError('/wt')), { allowUnverifiedPtyStop: true })
    await runFail(new Error(SUBMODULE_REMOVAL_REFUSAL), { allowFailedArchiveHook: true })
    await vi.waitFor(() => expect(tracked).toHaveLength(4))
    expect(tracked.slice(1).map((e) => e.props)).toEqual([
      delP('confirmed', 'none_reported', 'blocked', 'checkout_replaced'),
      delP('force_override', 'none_reported', 'blocked', 'checkout_unconfirmed'),
      delP('archive_override', 'none_reported', 'blocked', 'submodule_guard')
    ])
  })

  it('classifies unsupported reads, protects missing/sibling-dirty tabs, and proves watch supersession + disarm', async () => {
    const resetTracked = () => ((tracked.length = 0), wo.__resetWorkflowOutcomeTelemetryForTests())
    const s = mkSettings(true, SAMPLED)
    const clean = { openFiles: [{ id: 'f1', isDirty: false }], settings: s }
    const missing = { openFiles: [], settings: s }
    const siblingDirty = {
      openFiles: [
        { id: 'f1', isDirty: false },
        { id: 'f2', isDirty: true }
      ],
      editorBufferIdOf: { f1: 'b', f2: 'b' },
      editorBufferViews: { b: ['f1', 'f2'] },
      settings: s
    }
    const opts = { externalEventGeneration: 1 }
    const fileOk = { content: 'a', isBinary: false }
    const diffOk = { kind: 'text', originalContent: 'a', modifiedContent: 'b' }

    reads.observeExternalReadSuccess('content', undefined, clean, 'f1', fileOk)
    reads.observeExternalReadSuccess('content', opts, missing, 'f1', fileOk)
    reads.observeExternalReadSuccess('diff', opts, missing, 'f1', diffOk)
    reads.observeExternalReadSuccess('content', opts, siblingDirty, 'f1', fileOk)
    reads.observeExternalReadError('content', opts, siblingDirty, 'f1', new Error('ENOENT'))
    expect(tracked).toHaveLength(0)

    const bigDiff = { kind: 'binary', tooLarge: true, tooLargeForConnection: true }
    reads.observeExternalReadSuccess('diff', opts, clean, 'f1', bigDiff)
    reads.observeExternalReadSuccess('diff', opts, clean, 'f1', diffOk)
    reads.observeExternalReadError('content', opts, clean, 'f1', new Error(PAGED_UNSUP))
    reads.observeExternalReadSuccess('content', opts, clean, 'f1', fileOk)
    expect(tracked.map((e) => e.props)).toEqual([
      edP('diff', 'unsupported'),
      edP('content', 'unsupported')
    ])

    resetTracked()
    reads.observeExternalReadSuccess('diff', opts, clean, 'f1', { kind: 'binary', isImage: true })
    expect(tracked.map((e) => e.props)).toEqual([edP('diff', 'success')])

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

    watchMock.mockResolvedValueOnce('deferred')
    await rootsMod.acquireWatchRoot(roots, rootTarget, vi.fn())
    sendPause(true)
    sendPause(false)
    watchMock.mockResolvedValueOnce('watching')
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
