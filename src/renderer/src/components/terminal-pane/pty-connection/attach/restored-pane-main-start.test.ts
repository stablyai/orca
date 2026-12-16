// Switch-on invariants: restored panes, reloaded in-place restarts, sleep wakes and initial
// activation tabs start through main and never fall back to a window-owned fresh spawn.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  askMainToStartPane,
  resetPaneStartOwnersForTests,
  settlePaneStartOwner
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { AppState } from '@/store/types'

const mocks = vi.hoisted(() => {
  const layoutApplyCalls: { worktreeId: string; command: unknown }[] = []
  const runtimeRpcCalls: { target: unknown; method: string; params: unknown }[] = []
  const reportedErrors: { paneId: number; message: string }[] = []
  type MockStoreState = {
    activeWorktreeId: string
    repos: unknown[]
    worktreesByRepo: Record<string, unknown[]>
    folderWorkspaces: unknown[]
    projectGroups: unknown[]
    tabsByWorktree: Record<
      string,
      { id: string; ptyId: string | null; generation?: number; shellOverride?: string }[]
    >
    ptyIdsByTabId: Record<string, string[]>
    terminalLayoutsByTabId: Record<
      string,
      { root?: unknown; ptyIdsByLeafId?: Record<string, string> }
    >
    terminalPaneStartsByPaneKey: Record<string, { status: string; reason?: string }>
    terminalPaneResumeOutcomesByPaneKey: Record<string, unknown>
    sleepingAgentSessionsByPaneKey: Record<string, unknown>
    agentStatusByPaneKey: Map<string, unknown>
    deleteStateByWorktreeId: Record<string, unknown>
    pendingWorktreeCreations: unknown[]
  }
  const state: MockStoreState = {
    activeWorktreeId: 'wt-1',
    // A local repo workspace: no SSH connection, no WSL path.
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {},
    terminalPaneStartsByPaneKey: {},
    terminalPaneResumeOutcomesByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    agentStatusByPaneKey: new Map(),
    deleteStateByWorktreeId: {},
    pendingWorktreeCreations: []
  }
  const storeState = {
    ...state,
    clearSleepingAgentSession: vi.fn(),
    consumeSuppressedPtyExit: () => false,
    isPtyShutdownPending: () => false,
    reconcileWorktreeTabModel: () => ({ renderableTabCount: 0 })
  }
  const storeSubscribers = new Set<(state: typeof storeState) => void>()
  const routing: {
    routedOrigin: boolean
    deferApply: boolean
    noopStartPane: boolean
    applyResult: Record<string, unknown>
    pendingApply: (() => void) | null
    flushPendingApply: () => void
  } = {
    routedOrigin: false,
    deferApply: false,
    noopStartPane: false,
    applyResult: {},
    pendingApply: null,
    flushPendingApply() {
      const fn = this.pendingApply
      this.pendingApply = null
      fn?.()
    }
  }
  return {
    layoutApplyCalls,
    runtimeRpcCalls,
    reportedErrors,
    storeSubscribers,
    storeState,
    routing
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mocks.storeState,
    subscribe: (listener: (state: typeof mocks.storeState) => void) => {
      mocks.storeSubscribers.add(listener)
      return () => {
        mocks.storeSubscribers.delete(listener)
      }
    }
  }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.storeState,
    subscribe: (listener: (state: typeof mocks.storeState) => void) => {
      mocks.storeSubscribers.add(listener)
      return () => {
        mocks.storeSubscribers.delete(listener)
      }
    }
  }
}))

vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => null
}))

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    worktreeId: string,
    command: unknown,
    handlers: {
      apply?: (result?: unknown, origin?: { framesKey: string; routed: boolean }) => void
    }
  ) => {
    mocks.layoutApplyCalls.push({ worktreeId, command })
    const finish = (): void => {
      if (
        !mocks.routing.noopStartPane &&
        command &&
        typeof command === 'object' &&
        'type' in command &&
        (command.type === 'startPane' || command.type === 'restartPane') &&
        'paneKey' in command &&
        typeof command.paneKey === 'string'
      ) {
        // Main publishes the pane as starting before its layout.apply reply fires apply().
        mocks.storeState.terminalPaneStartsByPaneKey[command.paneKey] = { status: 'starting' }
      }
      handlers.apply?.(
        mocks.routing.applyResult,
        mocks.routing.routedOrigin
          ? { framesKey: 'env-paired-1', routed: true }
          : { framesKey: 'local', routed: false }
      )
    }
    if (mocks.routing.deferApply) {
      mocks.routing.pendingApply = finish
    } else {
      finish()
    }
    return true
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (target: unknown, method: string, params: unknown) => {
    mocks.runtimeRpcCalls.push({ target, method, params })
    if (method === 'layout.apply' && params && typeof params === 'object' && 'command' in params) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
      const command = params.command as { tabId?: string; leafId?: string }
      return Promise.resolve({
        ok: true,
        frameSeq: 1,
        result: { tabId: command.tabId, leafId: command.leafId }
      })
    }
    const tabParams =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
      params && typeof params === 'object' ? (params as { tabId?: string; leafId?: string }) : {}
    return Promise.resolve({
      frameSeq: 1,
      tabId: tabParams.tabId,
      leafId: tabParams.leafId,
      terminal: { id: 'pty-main-initial', ptyId: 'pty-main-initial' }
    })
  }
}))

vi.mock('@/runtime/workspace-layout/frames/layout-frame-position', () => ({
  afterLayoutFrame: (_frameSeq: unknown, fn: () => void) => fn()
}))

vi.mock('@/runtime/workspace-layout/intents/layout-owner-pane-intents', () => ({
  expectTabRowFields: () => () => {}
}))

vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: () => {}
}))

vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: () => Promise.resolve()
}))

import { runDeferredSessionAttach } from '../deferred-session-attach'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import { PANE_NOT_LIVE_ERROR } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { restartMainStartedPane, ROUTED_RESTART_BIND_TIMEOUT_MS } from './main-pane-attach'
import {
  defersToMainPaneStart,
  ROUTED_START_WAIT_TIMEOUT_MS,
  startPaneThroughMainThenAttach
} from '../spawn/main-pane-start-request'
import { waitsForMainPaneStart } from '../spawn/main-pane-start-wait'
import { attachToMainResumedSleepPane } from '../spawn/main-resumed-sleep-pane'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createInitialTerminalThroughLayoutOwner } from '@/store/terminals/tabs/creation/terminal-tab-create-through-layout-owner'

const WORKTREE_ID = 'wt-1'
const TAB_ID = 'tab-restored-1'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function makeSession(overrides: Partial<ConnectPanePtySession> = {}): ConnectPanePtySession {
  const tabId = overrides.deps?.tabId ?? TAB_ID
  const leafId = overrides.pane?.leafId ?? LEAF_ID
  const cacheKey = `${tabId}:${leafId}`
  const pane = { id: 1, leafId }
  const transport = {
    connect: vi.fn((options?: { attachPane?: { onReply: (reply: unknown) => void } }) => {
      const starting = mocks.storeState.terminalPaneStartsByPaneKey[cacheKey]?.status === 'starting'
      // An unbound pane main holds with no start asked for yet answers `unstarted`.
      options?.attachPane?.onReply({ state: starting ? 'unknown' : 'unstarted' })
      return Promise.resolve(null)
    }),
    attach: vi.fn(() => Promise.resolve(null)),
    getPtyId: () => null
  }
  const deps = {
    tabId,
    worktreeId: WORKTREE_ID,
    restoredLeafId: leafId,
    restoredPtyIdByLeafId: {},
    isVisibleRef: { current: true },
    paneTransportsRef: { current: new Map([[1, transport]]) },
    onPtyErrorRef: {
      current: (paneId: number, message: string) => {
        mocks.reportedErrors.push({ paneId, message })
      }
    },
    clearTabPtyId: () => {},
    ...overrides.deps
  }
  let replaced = overrides.pendingReplacedPtyId ?? null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the connect/attach/sleep session surface.
  return {
    pane,
    deps,
    cacheKey,
    cols: 80,
    rows: 24,
    tabGeneration: 0,
    disposed: false,
    runtimeEnvironmentId: null,
    unservedSshTargetId: null,
    legacyRelayBridgePtyId: null,
    hadExistingPaneTransportAtConnect: false,
    mountFollowsTerminalPark: false,
    transport,
    transportStreamGeneration: 1,
    waitTeardowns: [],
    pendingReplacedPtyId: replaced,
    claimPendingReplacedPtyId: () => {
      const value = replaced
      replaced = null
      return value
    },
    getSleepingRecordForPane: () => undefined,
    buildColdRestoreAgentResumeStartup: () => null,
    captureTransportOutputCallbacks: (onError: (message: string) => void) => ({
      generation: 1,
      launchContext: null,
      callbacks: { onError }
    }),
    beginReattachLiveDataDeferral: () => {},
    finishReattachLiveDataDeferral: () => {},
    shouldDeclareHiddenAtSpawn: () => false,
    resetFreshSpawnFollowOutput: () => {},
    showSessionRestoredBanner: () => {},
    settlePaneAttachAttempt: () => {},
    handleReattachResult: vi.fn(() => Promise.resolve(true)),
    applyInitialAgentStatus: vi.fn(),
    settlePaneSerializerAfterReplay: vi.fn(() => Promise.resolve()),
    enterSpawnDeferredSleep: vi.fn(),
    reportError: (message: string) => {
      mocks.reportedErrors.push({ paneId: 1, message })
    },
    startFreshSpawn: vi.fn(() => Promise.resolve(null)),
    startFreshColdRestoreAgentResume: vi.fn(() => Promise.resolve(null)),
    ...overrides
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
  } as unknown as ConnectPanePtySession
}

function makeSleepStartup(): ColdRestoreAgentResumeStartup {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal workspace-sleep resume startup matching attachToMainResumedSleepPane inputs.
  return {
    agent: 'codex',
    command: 'codex resume s1',
    env: {},
    launchConfig: { agentCommand: 'codex', agentArgs: '', agentEnv: {} },
    resumeProviderSession: { key: 'session_id', id: 's1' },
    resumeOrigin: 'saved',
    resumeSource: { cancelled: false },
    launchToken: 'wake-token-1',
    useLiveEntry: false,
    hasSleepingRecord: true,
    sleepingRecordEntry: {
      paneKey: PANE_KEY,
      record: {
        paneKey: PANE_KEY,
        worktreeId: WORKTREE_ID,
        agent: 'codex',
        providerSession: { key: 'session_id', id: 's1' },
        origin: 'worktree-sleep',
        state: 'working'
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
  } as unknown as ColdRestoreAgentResumeStartup
}

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('restored panes and initial activation tabs start in main, never through window fresh spawn', () => {
  const resumeSleptPane =
    vi.fn<
      (
        pane: { worktreeId: string; tabId: string; leafId: string },
        automatic?: boolean
      ) => Promise<boolean>
    >()

  beforeEach(() => {
    resetPaneStartOwnersForTests()
    mocks.layoutApplyCalls.length = 0
    mocks.runtimeRpcCalls.length = 0
    mocks.reportedErrors.length = 0
    mocks.storeSubscribers.clear()
    mocks.routing.noopStartPane = false
    mocks.routing.applyResult = {}
    mocks.storeState.tabsByWorktree = {
      [WORKTREE_ID]: [{ id: TAB_ID, ptyId: null, generation: 0 }]
    }
    mocks.storeState.ptyIdsByTabId = { [TAB_ID]: [] }
    mocks.storeState.terminalLayoutsByTabId = {
      [TAB_ID]: { root: { type: 'leaf', leafId: LEAF_ID }, ptyIdsByLeafId: {} }
    }
    mocks.storeState.terminalPaneStartsByPaneKey = {}
    mocks.storeState.sleepingAgentSessionsByPaneKey = {}
    mocks.storeState.deleteStateByWorktreeId = {}
    mocks.storeState.repos = []
    mocks.storeState.worktreesByRepo = {}
    mocks.storeState.clearSleepingAgentSession.mockReset()
    resumeSleptPane.mockReset()
    vi.stubGlobal('window', {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {},
          settlePaneSerializer: async () => {}
        },
        worktrees: {
          resumeSleptPane
        }
      }
    })
  })

  it('starts an unbound restored pane through main startPane instead of window startFreshSpawn', async () => {
    // After app relaunch, paneStartOwner is empty and an unbound restored pane has no ptyId or sleeping mark.
    const session = makeSession()

    runDeferredSessionAttach(session)
    await flushAsync()

    expect(session.startFreshSpawn).not.toHaveBeenCalled()
    expect(mocks.layoutApplyCalls).toContainEqual({
      worktreeId: WORKTREE_ID,
      command: { type: 'startPane', tabId: TAB_ID, paneKey: PANE_KEY }
    })
  })

  it('starts a hidden unbound restored pane through main only on its first view', async () => {
    const session = makeSession()
    session.deps.isVisibleRef.current = false

    runDeferredSessionAttach(session)
    await flushAsync()
    expect(mocks.layoutApplyCalls).toEqual([])
    expect(session.mainPaneStartOnReveal).toBeTypeOf('function')

    session.mainPaneStartOnReveal!()
    await flushAsync()
    expect(session.startFreshSpawn).not.toHaveBeenCalled()
    expect(mocks.layoutApplyCalls).toContainEqual({
      worktreeId: WORKTREE_ID,
      command: { type: 'startPane', tabId: TAB_ID, paneKey: PANE_KEY }
    })
  })

  it('routes an in-place Restart of a restored/reloaded pane through main restartPane, never window startFreshSpawn', async () => {
    // After relaunch or window reload, paneStartOwner is undefined for the live restored pane.
    const liveRestartSession = makeSession({
      pendingReplacedPtyId: 'pty-restored-old',
      deps: {
        ...makeSession().deps,
        restartsPane: true
      }
    })

    runDeferredSessionAttach(liveRestartSession)
    await flushAsync()

    expect(liveRestartSession.startFreshSpawn).not.toHaveBeenCalled()
    expect(mocks.layoutApplyCalls).toContainEqual({
      worktreeId: WORKTREE_ID,
      command: { type: 'restartPane', tabId: TAB_ID, paneKey: PANE_KEY }
    })

    mocks.layoutApplyCalls.length = 0
    const diedRestartSession = makeSession({
      pendingReplacedPtyId: null,
      deps: {
        ...makeSession().deps,
        restartsPane: true
      }
    })

    runDeferredSessionAttach(diedRestartSession)
    await flushAsync()

    expect(diedRestartSession.startFreshSpawn).not.toHaveBeenCalled()
    expect(mocks.layoutApplyCalls).toContainEqual({
      worktreeId: WORKTREE_ID,
      command: { type: 'restartPane', tabId: TAB_ID, paneKey: PANE_KEY }
    })
  })

  it('a sleep wake of a main-started tab with a Windows shell attaches to main, never a window start', async () => {
    // The window asked main to start this tab, and main took it (a Windows tab saves its shell).
    mocks.storeState.tabsByWorktree = {
      [WORKTREE_ID]: [{ id: TAB_ID, ptyId: null, generation: 0, shellOverride: 'powershell.exe' }]
    }
    askMainToStartPane(PANE_KEY)
    settlePaneStartOwner(PANE_KEY, 'main')
    resumeSleptPane.mockResolvedValueOnce(true)
    const session = makeSession()
    const woken = { id: 'pty-woken' }
    session.transport.connect = vi.fn(
      (options: Parameters<ConnectPanePtySession['transport']['connect']>[0]) => {
        options.attachPane?.onReply({ state: 'attached', terminal: woken })
        return Promise.resolve(woken)
      }
    )
    session.transport.getPtyId = () => woken.id

    const ptyId = await attachToMainResumedSleepPane(
      session,
      { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID },
      makeSleepStartup(),
      {},
      false
    )

    expect(session.startFreshSpawn).not.toHaveBeenCalled()
    expect(ptyId).toBe('pty-woken')
  })

  it.each([
    { host: 'a macOS/Linux workspace', connectionId: undefined, shell: 'zsh' },
    { host: 'an SSH workspace', connectionId: 'ssh-1', shell: 'powershell.exe' }
  ])(
    'restores a saved-shell tab on $host through the window start, never a main start that refuses the shell',
    async ({ connectionId, shell }) => {
      mocks.storeState.repos = [{ id: 'repo-1', ...(connectionId ? { connectionId } : {}) }]
      mocks.storeState.worktreesByRepo = { 'repo-1': [{ id: WORKTREE_ID, repoId: 'repo-1' }] }
      mocks.storeState.tabsByWorktree = {
        [WORKTREE_ID]: [{ id: TAB_ID, ptyId: null, generation: 0, shellOverride: shell }]
      }

      // Relaunch: an unbound restored pane, then a Restart of it.
      const restored = makeSession()
      runDeferredSessionAttach(restored)
      await flushAsync()
      const restarted = makeSession({ pendingReplacedPtyId: 'pty-restored-old' })
      restarted.deps.restartsPane = true
      runDeferredSessionAttach(restarted)
      await flushAsync()

      expect(restored.startFreshSpawn).toHaveBeenCalledTimes(1)
      expect(restarted.startFreshSpawn).toHaveBeenCalledTimes(1)
      expect(mocks.layoutApplyCalls).toEqual([])
    }
  )

  it('sleep-wake attach never falls back to window startFreshSpawn, on success or failure', async () => {
    const pane = { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }

    // Visible pane where main's resumeSleptPane returns false: must never fall back to window fresh spawn.
    resumeSleptPane.mockResolvedValueOnce(false)
    const failedWakeSession = makeSession()
    await attachToMainResumedSleepPane(failedWakeSession, pane, makeSleepStartup(), {}, false)
    expect(failedWakeSession.startFreshSpawn).not.toHaveBeenCalled()

    // Happy path: main resumes the pane, and the window attaches attach-only without startFreshSpawn.
    resumeSleptPane.mockResolvedValueOnce(true)
    const okWakeSession = makeSession()
    await attachToMainResumedSleepPane(okWakeSession, pane, makeSleepStartup(), {}, false)
    expect(okWakeSession.startFreshSpawn).not.toHaveBeenCalled()
  })

  it('starts an initial activation tab in main so its mounted pane never calls window startFreshSpawn', async () => {
    mocks.storeState.tabsByWorktree = { [WORKTREE_ID]: [] }
    const fallbackCreate = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AppState slice read by createInitialTerminalThroughLayoutOwner.
    const started = createInitialTerminalThroughLayoutOwner(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
      () => mocks.storeState as unknown as AppState,
      WORKTREE_ID,
      fallbackCreate
    )
    expect(started).toBe(true)
    await flushAsync()
    expect(fallbackCreate).not.toHaveBeenCalled()

    // Extract the tabId and leafId created via either terminal.create or layout.apply createTerminalTab.
    const createCall = mocks.runtimeRpcCalls.find(
      (call) =>
        call.method === 'terminal.create' ||
        (call.method === 'layout.apply' &&
          typeof call.params === 'object' &&
          call.params !== null &&
          'command' in call.params &&
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
          (call.params as { command?: { type?: string } }).command?.type === 'createTerminalTab')
    )
    expect(createCall).toBeDefined()
    const payload =
      createCall!.method === 'terminal.create'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
          (createCall!.params as { tabId: string; leafId: string })
        : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
          (createCall!.params as { command: { tabId: string; leafId: string } }).command
    const { tabId, leafId } = payload
    expect(tabId).toBeTruthy()
    expect(leafId).toBeTruthy()

    // Main's frame draws the newly created initial tab, then its pane connects.
    mocks.storeState.tabsByWorktree = {
      [WORKTREE_ID]: [{ id: tabId, ptyId: null, generation: 0 }]
    }
    mocks.storeState.ptyIdsByTabId = { [tabId]: [] }
    mocks.storeState.terminalLayoutsByTabId = {
      [tabId]: { root: { type: 'leaf', leafId }, ptyIdsByLeafId: {} }
    }

    const session = makeSession({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
      pane: { id: 2, leafId } as unknown as ConnectPanePtySession['pane'],
      deps: {
        ...makeSession().deps,
        tabId,
        restoredLeafId: leafId,
        restoredPtyIdByLeafId: {}
      }
    })

    runDeferredSessionAttach(session)
    await flushAsync()

    expect(session.startFreshSpawn).not.toHaveBeenCalled()
    const mainStartedIt =
      mocks.runtimeRpcCalls.some((call) => call.method === 'terminal.create') ||
      mocks.layoutApplyCalls.some(
        (call) =>
          call.worktreeId === WORKTREE_ID &&
          typeof call.command === 'object' &&
          call.command !== null &&
          'type' in call.command &&
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
          (call.command as { type: string }).type === 'startPane' &&
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mocks narrow the recorded call shapes they built themselves.
          (call.command as { tabId?: string }).tabId === tabId
      )
    expect(mainStartedIt).toBe(true)
  })

  it('keeps waiting instead of spawning when a paired server pane transitions from starting to sleeping', () => {
    mocks.storeState.terminalPaneStartsByPaneKey = { [PANE_KEY]: { status: 'starting' } }
    const session = makeSession({ runtimeEnvironmentId: 'env-paired-1' })
    const connect = vi.fn()
    expect(waitsForMainPaneStart(session, connect)).toBe(true)
    expect(connect).not.toHaveBeenCalled()

    // Server puts the pane to sleep: must NOT wake/spawn a replacement terminal.
    mocks.storeState.terminalPaneStartsByPaneKey = { [PANE_KEY]: { status: 'sleeping' } }
    for (const listener of mocks.storeSubscribers) {
      listener(mocks.storeState)
    }
    expect(connect).not.toHaveBeenCalled()

    // Once the server wakes and clears sleeping status with a live binding, connect resumes.
    mocks.storeState.terminalPaneStartsByPaneKey = {}
    mocks.storeState.terminalLayoutsByTabId = {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-woken' }
      }
    }
    for (const listener of mocks.storeSubscribers) {
      listener(mocks.storeState)
    }
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('reattaches a routed pure-client restart once the replacement handle binds and bounds the wait on timeout (S3)', () => {
    vi.useFakeTimers()
    mocks.routing.routedOrigin = true
    const notify = () => mocks.storeSubscribers.forEach((l) => l(mocks.storeState))
    try {
      // Happy path: routed restart waits for replacement ptyId (ignoring replaced ptyId) and attaches it.
      const session = makeSession({
        runtimeEnvironmentId: 'env-paired-1',
        pendingReplacedPtyId: 'remote:env-paired-1:h-old'
      })
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-old' }
        }
      }
      restartMainStartedPane(session)
      expect(session.transport.connect).not.toHaveBeenCalled()

      // Start clears while old handle is still drawn -> still waits for the replacement handle.
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      notify()
      expect(session.transport.connect).not.toHaveBeenCalled()

      // Replacement handle arrives -> reattaches the new handle.
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-new' }
        }
      }
      notify()
      expect(session.transport.connect).toHaveBeenCalledTimes(1)
      expect(session.transport.connect).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'remote:env-paired-1:h-new' })
      )

      // Timeout path: replacement handle never arrives -> surfaces failure instead of hanging blank.
      mocks.reportedErrors.length = 0
      const stuckSession = makeSession({
        runtimeEnvironmentId: 'env-paired-1',
        pendingReplacedPtyId: 'remote:env-paired-1:h-old'
      })
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: { root: { type: 'leaf', leafId: LEAF_ID }, ptyIdsByLeafId: {} }
      }
      restartMainStartedPane(stuckSession)
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      notify()
      expect(mocks.reportedErrors).toHaveLength(0)
      vi.advanceTimersByTime(ROUTED_RESTART_BIND_TIMEOUT_MS)
      expect(mocks.reportedErrors).toHaveLength(1)
    } finally {
      mocks.routing.routedOrigin = false
      vi.useRealTimers()
    }
  })

  it('starts an unbound pure-client paired pane via startPane instead of fresh spawn and bounds the start wait (S3)', () => {
    vi.useFakeTimers()
    mocks.routing.routedOrigin = true
    const notify = () => mocks.storeSubscribers.forEach((l) => l(mocks.storeState))
    const stopRoute = provideServerLayoutApplyRoutes('env-paired-1', (ws) =>
      ws === WORKTREE_ID
        ? {
            environmentId: 'env-paired-1',
            serverTabId: (id) => id,
            desktopTabId: (id) => id,
            redraw: () => {},
            holdsEmptyGroups: true
          }
        : null
    )
    try {
      // Happy path: unbound pure-client pane sends startPane (never startFreshSpawn) and attaches once bound.
      const session = makeSession({ runtimeEnvironmentId: 'env-paired-1' })
      runDeferredSessionAttach(session)
      expect(session.startFreshSpawn).not.toHaveBeenCalled()
      expect(mocks.layoutApplyCalls).toContainEqual({
        worktreeId: WORKTREE_ID,
        command: { type: 'startPane', tabId: TAB_ID, paneKey: PANE_KEY }
      })
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-started' }
        }
      }
      notify()
      expect(session.transport.connect).toHaveBeenCalledTimes(1)
      expect(session.transport.connect).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'remote:env-paired-1:h-started' })
      )

      // R3-1: time the server reports the pane as `starting` must NOT trip the 15 s timeout;
      // a slow start (> 15 s) still attaches cleanly once starting clears with its bound handle.
      mocks.reportedErrors.length = 0
      const slowSession = makeSession({ runtimeEnvironmentId: 'env-paired-1' })
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: { root: { type: 'leaf', leafId: LEAF_ID }, ptyIdsByLeafId: {} }
      }
      runDeferredSessionAttach(slowSession)
      vi.advanceTimersByTime(ROUTED_START_WAIT_TIMEOUT_MS + 10_000)
      expect(mocks.reportedErrors).toHaveLength(0)
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-slow' }
        }
      }
      notify()
      expect(slowSession.transport.connect).toHaveBeenCalledTimes(1)
      expect(slowSession.transport.connect).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'remote:env-paired-1:h-slow' })
      )

      // R3-1 + S3 + S7: when the server never reports starting within 15 s, surface failure;
      // if the start resolves late after timeout, still attach its terminal and clear the failure card.
      mocks.reportedErrors.length = 0
      mocks.routing.deferApply = true
      mocks.routing.pendingApply = null
      const clearedErrors: [number, string | undefined][] = []
      const lateSession = makeSession({ runtimeEnvironmentId: 'env-paired-1' })
      lateSession.deps.onPtyErrorClearedRef = {
        current: (paneId, message) => clearedErrors.push([paneId, message])
      }
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: { root: { type: 'leaf', leafId: LEAF_ID }, ptyIdsByLeafId: {} }
      }
      runDeferredSessionAttach(lateSession)
      expect(mocks.reportedErrors).toHaveLength(0)
      vi.advanceTimersByTime(ROUTED_START_WAIT_TIMEOUT_MS)
      expect(mocks.reportedErrors).toHaveLength(1)
      expect(clearedErrors).toHaveLength(0)
      expect(lateSession.transport.connect).not.toHaveBeenCalled()

      // Late reply arrives with a bound handle -> must still attach and clear the timeout card!
      mocks.routing.flushPendingApply()
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'remote:env-paired-1:h-late' }
        }
      }
      notify()
      expect(lateSession.transport.connect).toHaveBeenCalledTimes(1)
      expect(lateSession.transport.connect).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'remote:env-paired-1:h-late' })
      )
      expect(clearedErrors).toEqual([
        [lateSession.pane.id, 'The terminal could not start: terminal_not_started']
      ])
    } finally {
      stopRoute()
      mocks.routing.routedOrigin = false
      mocks.routing.deferApply = false
      mocks.routing.noopStartPane = false
      mocks.routing.pendingApply = null
      vi.useRealTimers()
    }
  })

  it('shows a restored pane whose start main spent as exited with a Restart, never re-attaching its dead terminal (#70790)', async () => {
    // Main rules the start spent: it publishes no start and replies that nothing started.
    mocks.routing.noopStartPane = true
    mocks.routing.applyResult = { exited: true }
    // The attach-only view finds main holds no live terminal for the pane, and asks main to start it.
    const exitedPaneSession = (): ConnectPanePtySession => {
      const session = makeSession()
      session.deps.onPaneProcessDied = vi.fn()
      session.startFreshColdRestoreAgentResume = () =>
        startPaneThroughMainThenAttach(session, () => session.startFreshSpawn())
      vi.mocked(session.transport.connect).mockImplementation((options) =>
        Promise.resolve(options.callbacks.onError?.(PANE_NOT_LIVE_ERROR))
      )
      return session
    }
    const session = exitedPaneSession()
    session.deps.restoredPtyIdByLeafId = { [LEAF_ID]: 'pty-exited' }

    startDeferredSessionReattach(session, 'pty-exited')
    await flushAsync()

    expect(mocks.layoutApplyCalls.map(({ command }) => command)).toEqual([
      { type: 'startPane', tabId: TAB_ID, paneKey: PANE_KEY }
    ])
    expect(session.transport.connect).toHaveBeenCalledTimes(1)
    expect(mocks.reportedErrors).toEqual([])
    expect(session.startFreshSpawn).not.toHaveBeenCalled()
    expect(session.deps.onPaneProcessDied).toHaveBeenCalledTimes(1)

    // A reloaded saved-shell tab main does not restart: its Restart asks startPane, which main rules spent.
    mocks.storeState.tabsByWorktree[WORKTREE_ID] = [
      { id: TAB_ID, ptyId: 'pty-exited', shellOverride: 'powershell.exe' }
    ]
    const restarted = exitedPaneSession()
    restarted.deps.restartsPane = true

    runDeferredSessionAttach(restarted)
    await flushAsync()

    expect(mocks.layoutApplyCalls.at(-1)?.command).toMatchObject({ type: 'startPane' })
    expect(restarted.startFreshSpawn).toHaveBeenCalledTimes(1)
    expect(restarted.deps.onPaneProcessDied).not.toHaveBeenCalled()
  })

  it('does not loop startPane when main replies ok without clearing sleeping status (#69268)', async () => {
    const startPaneCalls = (): unknown[] =>
      mocks.layoutApplyCalls.filter(
        (c) =>
          typeof c.command === 'object' &&
          c.command !== null &&
          'type' in c.command &&
          c.command.type === 'startPane'
      )
    mocks.routing.noopStartPane = true
    try {
      mocks.storeState.terminalPaneStartsByPaneKey = { [PANE_KEY]: { status: 'sleeping' } }
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          ptyIdsByLeafId: { [LEAF_ID]: 'pty-live' }
        }
      }
      const session = makeSession({
        deps: {
          ...makeSession().deps,
          restoredLeafId: LEAF_ID,
          restoredPtyIdByLeafId: { [LEAF_ID]: 'pty-live' }
        }
      })
      let connects = 0
      const connect = (): void => {
        if (connects > 5) {
          throw new Error('startPane loop detected')
        }
        if (defersToMainPaneStart(session, connect)) {
          return
        }
        connects += 1
      }

      connect()

      expect(startPaneCalls()).toHaveLength(1)
      expect(connects).toBe(1)

      // Unbound sleeping pane whose startPane replies ok without leaving sleeping stops and shows failure.
      mocks.layoutApplyCalls.length = 0
      mocks.reportedErrors.length = 0
      mocks.storeState.terminalLayoutsByTabId = {
        [TAB_ID]: { root: { type: 'leaf', leafId: LEAF_ID }, ptyIdsByLeafId: {} }
      }
      const unboundSession = makeSession()
      let unboundConnects = 0
      const connectUnbound = (): void => {
        if (defersToMainPaneStart(unboundSession, connectUnbound)) {
          return
        }
        unboundConnects += 1
      }
      connectUnbound()
      expect(startPaneCalls()).toHaveLength(1)
      expect(unboundConnects).toBe(0)
      expect(mocks.reportedErrors).toHaveLength(1)

      // Attach-miss sleeping/unstarted loop guard: a noop startPane never re-sends startPane.
      mocks.layoutApplyCalls.length = 0
      const missSession = makeSession()
      mocks.storeState.terminalPaneStartsByPaneKey = {}
      runDeferredSessionAttach(missSession)
      await flushAsync()
      expect(startPaneCalls()).toHaveLength(1)
    } finally {
      mocks.routing.noopStartPane = false
    }
  })
})
