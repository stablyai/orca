import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import * as sc from '../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import { SUBMODULE_REMOVAL_REFUSAL } from '../../shared/worktree/removal/removal'
import type { Store } from '../persistence/loading-store/store'
import * as sampling from './event-sampling'
import { validate } from './validator'

type Cap = { distinctId: string; event: string; properties: Record<string, unknown> }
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
const imp = <T>(p: string) => vi.importActual<T>(p)

type Rec = Record<string, unknown>
const wo = await imp<{
  __resetWorkflowOutcomeTelemetryForTests: () => void
  classifyGitRemoteOutcomeError: (op: string, st: string, err: unknown) => Rec
  recordGitRemote: (t: unknown, op: string, st: string, res: string) => void
  recordGitRemoteError: (t: unknown, op: string, st: string, err: unknown) => void
}>('../../renderer/src/diagnostics/telemetry/workflow-outcomes')
const reads = await imp<{
  readEditorPanelFileContent: (k: string, o: unknown, fn: () => Promise<Rec>) => Promise<Rec>
  observeExternalReadSuccess: (op: string, o: unknown, s: unknown, id: string, r: unknown) => void
  observeExternalReadError: (op: string, o: unknown, s: unknown, id: string, e: unknown) => void
}>('../../renderer/src/components/editor/loading/editor-panel-file-reads')
const pause = await imp<{
  __resetLocalWatchPauseStoreForTests: () => void
  applyLocalWatchPausedPayload: (p: { worktreePath: string; paused: boolean }) => void
}>(
  '../../renderer/src/components/editor/external-changes/reload-from-disk/editor-watch-pause-store'
)
const rootsMod = await imp<{
  acquireWatchRoot: (
    r: Map<string, unknown>,
    t: unknown,
    onErr: (e: unknown) => void
  ) => Promise<void>
  refreshDeferredWatchRoot: (
    r: Map<string, unknown>,
    t: unknown,
    onErr: (e: unknown) => void
  ) => Promise<void> | undefined
  releaseWatchRoot: (r: Map<string, unknown>, t: unknown) => void
}>(
  '../../renderer/src/components/editor/external-changes/watching/editor-external-watch-local-roots'
)
const rmMod = await imp<{
  resolveArchiveDisposition: (r: unknown, w: boolean) => string
  createRemoveWorktree: (
    set: (fn: (s: Rec) => Rec) => void,
    get: () => Rec,
    complete: (a: { outcome?: Rec }) => Promise<Rec>
  ) => (t: { id: string; executionHostId: string | null }, f?: boolean, o?: Rec) => Promise<unknown>
}>('../../renderer/src/store/slices/worktrees/teardown/remove-worktree')
const syncMod = await imp<{
  createGitRemoteSync: (
    s: unknown,
    g: () => Rec
  ) => {
    syncBranch: (id: string, p: string, c?: string, t?: unknown, o?: Rec) => Promise<void>
  }
}>('../../renderer/src/store/slices/editor/git/git-remote-sync')
const storeMod = await imp<{ useAppStore: { setState: (p: Rec) => void } }>(
  '../../renderer/src/store/index'
)

const makeSettings = (optedIn: boolean | null, installId = SAMPLED) => ({
  ...getDefaultSettings('/home'),
  telemetry: { optedIn, installId, existedBeforeTelemetryRelease: false }
})
const makeStore = (optedIn: boolean, installId = SAMPLED): Store => {
  const settings = makeSettings(optedIn, installId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store test stub.
  return {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: vi.fn(),
    getRepos: () => []
  } as unknown as Store
}

describe('workflow outcome schemas, slots, and sampling', () => {
  beforeEach(() => {
    vi.resetModules()
    sampling.resetEventSamplingForSession()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    for (const v of [
      'ORCA_TELEMETRY_DISABLED',
      'DO_NOT_TRACK',
      'CI',
      'GITHUB_ACTIONS',
      'GITLAB_CI'
    ]) {
      vi.stubEnv(v, '')
    }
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
    expect(
      slotOf('git_remote_outcome', { operation: 'sync', result: 'success_with_stash_conflict' })
    ).toBe(0)
    expect(slotOf('workspace_delete_outcome', { mode: 'confirmed', result: 'mirror_only' })).toBe(
      15
    )
    expect(
      slotOf('editor_external_refresh_outcome', { operation: 'content', result: 'unsupported' })
    ).toBe(27)
    expect(slotOf('git_remote_outcome', { operation: 'bad', result: 'success' })).toBeNull()
    expect(
      slotOf('editor_external_refresh_outcome', { operation: 'content', result: 'blocked' })
    ).toBeNull()
    expect(sc.isWorkflowOutcomeSampledInstallId('00abc')).toBe(true)
    expect(sc.isWorkflowOutcomeSampledInstallId('01abc')).toBe(false)

    const okRows: [Parameters<typeof validate>[0], unknown][] = [
      [
        'git_remote_outcome',
        { operation: 'sync', stage: 'push', result: 'blocked', reason: 'push_hook' }
      ],
      [
        'workspace_delete_outcome',
        { mode: 'archive_override', archive: 'waived', result: 'success' }
      ],
      [
        'editor_external_refresh_outcome',
        { operation: 'watch_lost', result: 'failed', reason: 'watch_lost' }
      ],
      [
        'editor_external_change_conflict_shown',
        { surface: 'edit', transport: 'local', origin: 'live' }
      ]
    ]
    for (const [n, p] of okRows) {
      expect(validate(n, p).ok).toBe(true)
    }

    const badRows: [{ safeParse: (v: unknown) => { success: boolean } }, unknown][] = [
      [
        sc.gitRemoteOutcomeSchema,
        { operation: 'push', stage: 'push', result: 'success', branch: 'main' }
      ],
      [
        sc.gitRemoteOutcomeSchema,
        { operation: 'push', stage: 'push', result: 'success', reason: 'push_hook' }
      ],
      [
        sc.gitRemoteOutcomeSchema,
        { operation: 'push', stage: 'push', result: 'blocked', reason: 'network' }
      ],
      [
        sc.gitRemoteOutcomeSchema,
        { operation: 'push', stage: 'push', result: 'success_with_stash_conflict' }
      ],
      [
        sc.workspaceDeleteOutcomeSchema,
        { mode: 'confirmed', archive: 'none_reported', result: 'failed' }
      ],
      [
        sc.workspaceDeleteOutcomeSchema,
        { mode: 'confirmed', archive: 'none_reported', result: 'success', path: '/x' }
      ],
      [
        sc.editorExternalRefreshOutcomeSchema,
        { operation: 'content', result: 'failed', reason: 'diff_failed' }
      ],
      [sc.editorExternalRefreshOutcomeSchema, { operation: 'watch_lost', result: 'success' }]
    ]
    for (const [schema, p] of badRows) {
      expect(schema.safeParse(p).success).toBe(false)
    }
  })

  it('samples ^00 once per (op, class), allows success then late failure, and respects opt-out', async () => {
    const store = makeStore(true, SAMPLED)
    const sampled = () => store.getSettings().telemetry
    const unsampled = () => makeStore(true, UNSAMPLED).getSettings().telemetry
    const ok = { operation: 'push', stage: 'push', result: 'success' }
    const fail1 = { operation: 'push', stage: 'push', result: 'failed', reason: 'network' }
    const fail2 = { operation: 'push', stage: 'push', result: 'failed', reason: 'timeout' }
    const rate = sampling.telemetryEventSampleRate

    expect(rate('git_remote_outcome', ok, 1, unsampled)).toBe(0)
    expect(rate('git_remote_outcome', ok, 1, () => undefined)).toBe(0)
    expect(rate('git_remote_outcome', { operation: 'bad', result: 'success' }, 1, sampled)).toBe(0)
    expect(rate('git_remote_outcome', ok, 1, sampled)).toBe(1)
    sampling.noteTelemetryEventQueued('git_remote_outcome', ok, 1, store)
    expect(rate('git_remote_outcome', ok, 2, sampled)).toBe(0)
    expect(rate('git_remote_outcome', fail1, 3, sampled)).toBe(1)
    sampling.noteTelemetryEventQueued('git_remote_outcome', fail1, 3, store)
    expect(rate('git_remote_outcome', fail2, 4, sampled)).toBe(0)
    sampling.resetEventSamplingForSession()
    expect(rate('git_remote_outcome', ok, 5, sampled)).toBe(1)

    const client = await import('./client')
    let runStart: (() => void) | undefined
    client.initTelemetry(makeStore(true, SAMPLED), (cb) => ((runStart = cb), () => {}))
    runStart?.()
    await vi.waitFor(() => expect(fakeInstances).toHaveLength(1))
    const pullOk = {
      operation: 'pull' as const,
      stage: 'pull' as const,
      result: 'success' as const
    }
    const pullErr = {
      operation: 'pull' as const,
      stage: 'pull' as const,
      result: 'failed' as const,
      reason: 'network' as const
    }
    expect(client.track('git_remote_outcome', pullOk)).toBe(true)
    expect(client.track('git_remote_outcome', pullOk)).toBe(false)
    expect(client.track('git_remote_outcome', pullErr)).toBe(true)
    expect(fakeInstances[0]?.captured).toHaveLength(2)
    expect(fakeInstances[0]?.captured[0]?.properties).not.toHaveProperty('sample_rate')
    await client.shutdownTelemetry()

    fakeInstances.length = 0
    client.initTelemetry(makeStore(false, SAMPLED), (cb) => ((runStart = cb), () => {}))
    runStart?.()
    await vi.waitFor(() => expect(fakeInstances).toHaveLength(1))
    const delOk = {
      mode: 'confirmed' as const,
      archive: 'none_reported' as const,
      result: 'success' as const
    }
    expect(client.track('workspace_delete_outcome', delOk)).toBe(false)
    expect(fakeInstances[0]?.captured).toHaveLength(0)
    await client.shutdownTelemetry()
  })
})

describe('raw classification and synthetic workflow outcomes', () => {
  const tracked: { name: string; props: Rec }[] = []
  let watchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    tracked.length = 0
    wo.__resetWorkflowOutcomeTelemetryForTests()
    pause.__resetLocalWatchPauseStoreForTests()
    storeMod.useAppStore.setState({ settings: makeSettings(true, SAMPLED) })
    watchMock = vi.fn()
    const telemetryTrack = vi.fn(
      (name: string, props: Rec) => (tracked.push({ name, props }), Promise.resolve(true))
    )
    const unwatchWorktree = vi.fn(() => Promise.resolve(undefined))
    vi.stubGlobal('window', {
      api: { telemetryTrack, fs: { watchWorktree: watchMock, unwatchWorktree } }
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    wo.__resetWorkflowOutcomeTelemetryForTests()
    pause.__resetLocalWatchPauseStoreForTests()
  })

  it('classifies raw Git stops, records sync, suppresses 10x repeats, and skips unsampled', async () => {
    const cases: [string, string, string, string][] = [
      ['pull', 'pull', 'fatal: Not possible to fast-forward, aborting.', 'ff_only'],
      [
        'push',
        'push',
        'error: failed to push some refs\nhusky - pre-push script failed (code 1)',
        'push_hook'
      ],
      [
        'pull',
        'pull',
        'error: Your local changes to the following files would be overwritten by merge:',
        'local_changes'
      ],
      [
        'pull',
        'pull',
        'error: The following untracked working tree files would be overwritten by merge:',
        'untracked_files'
      ],
      [
        'sync',
        'pull',
        'CONFLICT (content): Merge conflict\nAutomatic merge failed',
        'merge_conflict'
      ]
    ]
    for (const [op, st, msg, reason] of cases) {
      expect(wo.classifyGitRemoteOutcomeError(op, st, new Error(msg))).toEqual({
        result: 'blocked',
        reason
      })
    }

    const st = {
      settings: makeSettings(true, SAMPLED),
      beginRemoteOperation: () => () => {},
      setUpstreamStatus: vi.fn(),
      fetchUpstreamStatus: vi.fn(async () => null),
      worktreesByRepo: {},
      detectedWorktreesByRepo: {}
    }
    syncMocks.fetchRuntimeGit.mockResolvedValue(undefined)
    syncMocks.getRuntimeGitUpstreamStatus
      .mockResolvedValueOnce({
        hasUpstream: true,
        upstreamName: 'origin/main',
        ahead: 0,
        behind: 1
      })
      .mockResolvedValueOnce({
        hasUpstream: true,
        upstreamName: 'origin/main',
        ahead: 0,
        behind: 0
      })
    syncMocks.pullRuntimeGit.mockResolvedValue({ autostashConflict: false })

    const syncer = syncMod.createGitRemoteSync(vi.fn(), () => st)
    await syncer.syncBranch('wt-1', '/repo', undefined, undefined, {
      runtimeTarget: { kind: 'local' }
    })
    for (let i = 0; i < 10; i++) {
      wo.recordGitRemote(SAMPLED_TEL, 'sync', 'pull', 'success')
      wo.recordGitRemoteError(SAMPLED_TEL, 'sync', 'push', new Error('Could not resolve host'))
    }
    expect(tracked.map((e) => e.props)).toEqual([
      { operation: 'sync', stage: 'pull', result: 'success' },
      { operation: 'sync', stage: 'push', result: 'failed', reason: 'network' }
    ])

    tracked.length = 0
    wo.__resetWorkflowOutcomeTelemetryForTests()
    wo.recordGitRemote({ optedIn: true, installId: UNSAMPLED }, 'push', 'push', 'success')
    expect(tracked).toHaveLength(0)
  })

  it('records delete archive waiver, recovered success, and submodule_guard', async () => {
    const waived = { archiveHookOverride: { outcome: 'exited', exitCode: 1, output: '' } }
    expect(rmMod.resolveArchiveDisposition(waived, true)).toBe('waived')
    const state: Rec = {
      settings: makeSettings(true, SAMPLED),
      worktreesByRepo: {
        repo1: [{ id: 'repo1::/wt', repoId: 'repo1', path: '/wt', hostId: 'local' }]
      },
      detectedWorktreesByRepo: {},
      deleteStateByWorktreeId: {},
      clearWorktreeDeleteState: vi.fn()
    }
    const set = (fn: (s: Rec) => Rec) => void Object.assign(state, fn(state))
    const target = { id: 'repo1::/wt', executionHostId: 'local' }
    const rmOk = rmMod.createRemoveWorktree(
      set,
      () => state,
      async (a) => {
        if (a.outcome) {
          a.outcome.archive = 'waived'
        }
        return { ok: true }
      }
    )
    await rmOk(target, false, { allowFailedArchiveHook: true })
    const rmGuard = rmMod.createRemoveWorktree(
      set,
      () => state,
      async () => {
        throw new Error(SUBMODULE_REMOVAL_REFUSAL)
      }
    )
    await rmGuard(target, false)
    expect(tracked.map((e) => e.props)).toEqual([
      { mode: 'archive_override', archive: 'waived', result: 'success' },
      { mode: 'confirmed', archive: 'none_reported', result: 'blocked', reason: 'submodule_guard' }
    ])
  })

  it('records current external reads only and deferred vs watching then paused', async () => {
    const s = makeSettings(true, SAMPLED)
    const clean = { openFiles: [{ id: 'f1', isDirty: false }], settings: s }
    const dirty = {
      openFiles: [{ id: 'f1', isDirty: true }],
      editorDrafts: { f1: 'x' },
      settings: s
    }
    const doc = { content: 'a', isBinary: false }
    reads.observeExternalReadSuccess('content', undefined, clean, 'f1', doc)
    reads.observeExternalReadSuccess('content', { externalEventGeneration: 1 }, dirty, 'f1', doc)
    reads.observeExternalReadError(
      'content',
      { externalEventGeneration: 2 },
      dirty,
      'f1',
      new Error('ENOENT')
    )
    expect(tracked).toHaveLength(0)

    const startRead = vi.fn(async () => ({ content: 'fresh', isBinary: false }))
    const opts = { force: true, externalEventGeneration: 3 }
    const [first] = await Promise.all(
      Array.from({ length: 10 }, () => reads.readEditorPanelFileContent('k', opts, startRead))
    )
    expect(startRead).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 10; i++) {
      reads.observeExternalReadSuccess('content', opts, clean, 'f1', first)
    }

    const roots = new Map<string, unknown>()
    const rootTarget = { worktreePath: '/repo', connectionId: undefined }
    watchMock.mockResolvedValueOnce('deferred')
    await rootsMod.acquireWatchRoot(roots, rootTarget, vi.fn())
    pause.applyLocalWatchPausedPayload({ worktreePath: '/repo', paused: true })
    pause.applyLocalWatchPausedPayload({ worktreePath: '/repo', paused: false })
    watchMock.mockResolvedValueOnce('watching')
    await rootsMod.refreshDeferredWatchRoot(roots, rootTarget, vi.fn())
    for (let i = 0; i < 10; i++) {
      pause.applyLocalWatchPausedPayload({ worktreePath: '/repo', paused: true })
    }
    rootsMod.releaseWatchRoot(roots, rootTarget)
    expect(tracked.map((e) => e.props)).toEqual([
      { operation: 'content', result: 'success' },
      { operation: 'watch_install', result: 'success' },
      { operation: 'watch_lost', result: 'failed', reason: 'watch_lost' }
    ])
  })
})
