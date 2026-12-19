import type * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../../../shared/terminal/daemon/newer-daemon-hold'
import {
  askMainToStartPane,
  resetPaneStartOwnersForTests,
  settlePaneStartOwner
} from '@/store/terminals/tabs/creation/pane-start-owner'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PtyConnectionDeps } from '../pty-connection-deps'

const mocks = vi.hoisted(() => {
  const layoutApplyCalls: { worktreeId: string; command: unknown }[] = []
  const reportedErrors: { paneId: number; message: string }[] = []
  const heldForNewerDaemon: { ptyId: string }[] = []
  const connectDepsCalls: PtyConnectionDeps[] = []
  const storeSubscribers = new Set<() => void>()
  const terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }> = {}
  const terminalPaneStartsByPaneKey: Record<
    string,
    { status: string; reason?: string; exitCode?: number }
  > = {}
  const storeState = {
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId,
    terminalPaneStartsByPaneKey,
    terminalPaneResumeOutcomesByPaneKey: {},
    consumeSuppressedPtyExit: () => false,
    isPtyShutdownPending: () => false
  }
  return {
    layoutApplyCalls,
    reportedErrors,
    heldForNewerDaemon,
    connectDepsCalls,
    storeSubscribers,
    storeState
  }
})

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useCallback: <T extends (...args: never[]) => unknown>(fn: T): T => fn
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mocks.storeState,
    subscribe: (listener: () => void) => {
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
    subscribe: (listener: () => void) => {
      mocks.storeSubscribers.add(listener)
      return () => {
        mocks.storeSubscribers.delete(listener)
      }
    }
  }
}))

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    worktreeId: string,
    command: unknown,
    handlers: { apply?: () => void }
  ) => {
    mocks.layoutApplyCalls.push({ worktreeId, command })
    handlers.apply?.()
    return true
  }
}))

vi.mock('../spawn/newer-daemon-hold-pane', () => ({
  holdForNewerDaemon: (_session: unknown, ptyId: string) => {
    mocks.heldForNewerDaemon.push({ ptyId })
  }
}))

vi.mock('../connect-pane-pty', () => ({
  connectPanePty: (_pane: unknown, _manager: unknown, deps: PtyConnectionDeps) => {
    mocks.connectDepsCalls.push(deps)
    return { dispose: () => {} }
  }
}))

vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: () => Promise.resolve()
}))

import { runDeferredSessionAttach } from '../deferred-session-attach'
import { runDeferredSessionReattachChoice } from '../reattach/deferred-session-reattach-choice'
import { reattachMainStartedPane } from './main-pane-attach'
import { onPaneAttachMiss } from './main-pane-attach-miss'
import {
  defersToMainPaneStart,
  startPaneThroughMainThenAttach
} from '../spawn/main-pane-start-request'
import { usePaneProcessRestart as createPaneProcessRestart } from '../../process-exit/use-pane-process-restart'

const TAB_ID = 'tab-restart-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function makeSession(overrides: Partial<ConnectPanePtySession> = {}): ConnectPanePtySession {
  const pane = { id: 1, leafId: LEAF_ID }
  const transport = {
    connect: vi.fn(() => Promise.resolve(null)),
    getPtyId: () => null
  }
  const deps = {
    tabId: TAB_ID,
    worktreeId: 'wt-1',
    isVisibleRef: { current: true },
    paneTransportsRef: { current: new Map([[1, transport]]) },
    onPtyErrorRef: {
      current: (paneId: number, message: string) => {
        mocks.reportedErrors.push({ paneId, message })
      }
    },
    ...overrides.deps
  }
  let replaced = overrides.pendingReplacedPtyId ?? null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the attach/restart session surface.
  return {
    pane,
    cacheKey: PANE_KEY,
    disposed: false,
    transport,
    transportStreamGeneration: 1,
    waitTeardowns: [],
    pendingReplacedPtyId: replaced,
    claimPendingReplacedPtyId: () => {
      const value = replaced
      replaced = null
      return value
    },
    captureTransportOutputCallbacks: () => ({
      generation: 1,
      launchContext: null,
      callbacks: {}
    }),
    beginReattachLiveDataDeferral: () => {},
    finishReattachLiveDataDeferral: () => {},
    shouldDeclareHiddenAtSpawn: () => false,
    reportError: (message: string) => {
      mocks.reportedErrors.push({ paneId: 1, message })
    },
    startFreshSpawn: vi.fn(() => Promise.resolve(null)),
    ...overrides,
    deps
  } as unknown as ConnectPanePtySession
}

function makeRestartHarness(transportPtyId: string | null) {
  const pane = { id: 1, leafId: LEAF_ID }
  const detached: unknown[] = []
  const destroyed: number[] = []
  const transport = {
    getPtyId: () => transportPtyId,
    detach: (opts: unknown) => detached.push(opts),
    destroy: () => destroyed.push(1)
  }
  const paneTransportsRef = { current: new Map<number, unknown>([[1, transport]]) }
  const panePtyBindingsRef = { current: new Map<number, { dispose: () => void }>() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness provides the exact controller callbacks handleRestartPane invokes.
  const { handleRestartPane } = createPaneProcessRestart({
    clearCodexRestartNotice: () => {},
    clearExitedPanePtyLayoutBinding: () => {},
    clearRuntimePaneTitle: () => {},
    clearTabPtyId: () => {},
    cwd: '/tmp/wt',
    dispatchNotification: () => {},
    initialLayoutRef: { current: null },
    isActiveRef: { current: true },
    isVisibleRef: { current: true },
    markTerminalBell: () => {},
    handlePaneProcessDied: () => {},
    managerRef: {
      current: {
        getPanes: () => [pane],
        setActivePane: () => {}
      }
    },
    onAgentExitedRef: { current: () => {} },
    onPtyErrorClearedRef: { current: () => {} },
    onPtyErrorRef: { current: () => {} },
    onPtyExitRef: { current: () => {} },
    onPtyRecoveryStateRef: { current: () => {} },
    paneKittyKeyboardModesRef: { current: new Map() },
    paneLastThemeModeRef: { current: new Map() },
    paneMode2031Ref: { current: new Map() },
    panePtyBindingsRef,
    paneTransportsRef,
    replayingPanesRef: { current: new Set() },
    setCacheTimerStartedAt: () => {},
    setRuntimePaneTitle: () => {},
    setTerminalError: () => {},
    setTerminalErrorsByPaneId: () => {},
    showRestoredSessionBanner: () => {},
    suppressPtyExit: () => {},
    syncPanePtyLayoutBinding: () => {},
    tabId: TAB_ID,
    updateTabPtyId: () => {},
    updateTabTitle: () => {},
    worktreeId: 'wt-1'
  } as never)
  return { handleRestartPane, detached, destroyed }
}

describe('main-started pane attach and in-place restart', () => {
  beforeEach(() => {
    resetPaneStartOwnersForTests()
    mocks.layoutApplyCalls.length = 0
    mocks.reportedErrors.length = 0
    mocks.heldForNewerDaemon.length = 0
    mocks.connectDepsCalls.length = 0
    mocks.storeSubscribers.clear()
    mocks.storeState.terminalLayoutsByTabId = {}
    // Stub preload serializer calls used by connectMainStartedPane when attach runs after restart.
    vi.stubGlobal('window', {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {},
          settlePaneSerializer: async () => {}
        }
      }
    })
  })

  it('routes a live in-place restart (account switch) through main restartPane, never fresh spawn', () => {
    askMainToStartPane(PANE_KEY)
    settlePaneStartOwner(PANE_KEY, 'main')

    const { handleRestartPane } = makeRestartHarness('pty-old')
    handleRestartPane(1, { command: 'codex --resume', launchAgent: 'codex' }, { focus: true })

    expect(mocks.connectDepsCalls).toHaveLength(1)
    const deps = mocks.connectDepsCalls[0]!
    expect(deps.replacesPtyId).toBe('pty-old')

    const session = makeSession({ pendingReplacedPtyId: deps.replacesPtyId ?? null })
    runDeferredSessionAttach(session)

    expect(mocks.layoutApplyCalls).toEqual([
      {
        worktreeId: 'wt-1',
        command: { type: 'restartPane', tabId: TAB_ID, paneKey: PANE_KEY }
      }
    ])
    expect(session.startFreshSpawn).not.toHaveBeenCalled()
  })

  it('routes a died-pane Restart (after transport exited and cleared ptyId) through main restartPane', () => {
    askMainToStartPane(PANE_KEY)
    settlePaneStartOwner(PANE_KEY, 'main')

    // After process exit, ipc-pty-transport markExited() sets transport.getPtyId() to null.
    const { handleRestartPane } = makeRestartHarness(null)
    handleRestartPane(1, null, { focus: true })

    if (mocks.connectDepsCalls.length > 0) {
      const deps = mocks.connectDepsCalls[0]!
      const session = makeSession({
        pendingReplacedPtyId: deps.replacesPtyId ?? null,
        deps: {
          ...makeSession().deps,
          ...deps
        }
      })
      runDeferredSessionAttach(session)
    }

    expect(mocks.layoutApplyCalls).toEqual([
      {
        worktreeId: 'wt-1',
        command: { type: 'restartPane', tabId: TAB_ID, paneKey: PANE_KEY }
      }
    ])
  })

  it('re-attaches once when the binding frame already landed before an unstarted/unknown attach reply, without looping', () => {
    mocks.storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-bound' }
    }
    const session = makeSession()
    const reattach = vi.fn(() => Promise.resolve(false))

    onPaneAttachMiss(session, { state: 'unstarted' }, reattach)
    expect(reattach).toHaveBeenCalledTimes(1)

    // A second miss for the same already-tried binding must not loop.
    onPaneAttachMiss(session, { state: 'unstarted' }, reattach)
    expect(reattach).toHaveBeenCalledTimes(1)

    // A new binding from a subsequent start re-attaches once.
    mocks.storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-next' }
    }
    for (const listener of mocks.storeSubscribers) {
      listener()
    }
    expect(reattach).toHaveBeenCalledTimes(2)
  })

  it('offers Restart and Close for a pane whose main-started terminal ended, never re-attaching it (#70790)', () => {
    const session = makeSession()
    session.deps.onPaneProcessDied = vi.fn()
    const reattach = vi.fn(() => Promise.resolve(false))

    onPaneAttachMiss(session, { state: 'exited' }, reattach)

    expect(session.deps.onPaneProcessDied).toHaveBeenCalledWith(
      expect.objectContaining({ paneId: 1, reason: 'ended' })
    )
    expect(reattach).not.toHaveBeenCalled()
    expect(mocks.reportedErrors).toEqual([])
  })

  it('shows the newer-daemon Reopen card for a held miss instead of a raw error toast', () => {
    mocks.storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-held' }
    }
    const session = makeSession()
    const reattach = vi.fn(() => Promise.resolve(true))

    onPaneAttachMiss(session, { state: 'held', reason: NEWER_DAEMON_HOLD_ERROR }, reattach)

    expect(mocks.heldForNewerDaemon).toEqual([{ ptyId: 'pty-held' }])
    expect(mocks.reportedErrors).toEqual([])
  })

  it('arms pane-owner retry when main-started attach fails with terminal_pane_owner_unverified', async () => {
    vi.stubGlobal('window', {
      api: {
        pty: {
          declarePendingPaneSerializer: vi.fn(() => Promise.resolve(null)),
          clearPendingPaneSerializer: vi.fn(() => Promise.resolve())
        }
      }
    })
    try {
      const connect = vi.fn((opts: { callbacks?: { onError?: (message: string) => void } }) => {
        opts.callbacks?.onError?.('terminal_pane_owner_unverified')
        return Promise.resolve(undefined)
      })
      const session = makeSession({
        captureTransportOutputCallbacks: (onError) => ({
          generation: 1,
          launchContext: null,
          callbacks: {
            onData: () => {},
            onExit: () => {},
            onError
          }
        })
      })
      session.transport.connect = connect

      const attached = await reattachMainStartedPane(session)
      expect(attached).toBe(false)

      expect(mocks.reportedErrors).toEqual([
        { paneId: 1, message: 'terminal_pane_owner_unverified' }
      ])
      expect(typeof session.transport.retryPaneOwner).toBe('function')
      expect(typeof session.transport.retryRecovery).toBe('function')
      expect(connect).toHaveBeenCalledTimes(1)

      const retryPromise = session.transport.retryPaneOwner?.()
      await retryPromise
      expect(connect).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('defers passive exited panes until status leaves exited, but never blocks explicit Restart', () => {
    mocks.storeState.terminalPaneStartsByPaneKey = {
      [PANE_KEY]: { status: 'exited', exitCode: 1 }
    }
    const connect = vi.fn()
    const passiveSession = makeSession()
    expect(defersToMainPaneStart(passiveSession, connect)).toBe(true)
    expect(connect).not.toHaveBeenCalled()

    // When another window or mobile restarts the pane (status leaves exited), connect resumes.
    mocks.storeState.terminalPaneStartsByPaneKey = {}
    for (const listener of mocks.storeSubscribers) {
      listener()
    }
    expect(connect).toHaveBeenCalledTimes(1)

    // Explicit Restart bypasses exited deferral immediately even while store still shows exited.
    mocks.storeState.terminalPaneStartsByPaneKey = {
      [PANE_KEY]: { status: 'exited', exitCode: 1 }
    }
    const restartSession = makeSession({
      deps: { ...makeSession().deps, restartsPane: true }
    })
    expect(defersToMainPaneStart(restartSession, vi.fn())).toBe(false)
  })

  it('attaches a fast same-ID main start when status already settled, but stops when store shows exited', async () => {
    mocks.storeState.terminalPaneStartsByPaneKey = {}
    mocks.storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-reused' }
    }
    const fastSession = makeSession({
      resetFreshSpawnFollowOutput: () => {},
      buildColdRestoreAgentResumeStartup: () => null,
      handleReattachResult: vi.fn(() => Promise.resolve(true)),
      settlePaneSerializerAfterReplay: vi.fn(() => Promise.resolve())
    })
    fastSession.deps.restoredLeafId = LEAF_ID
    fastSession.deps.restoredPtyIdByLeafId = { [LEAF_ID]: 'pty-reused' }
    const fastResult = await startPaneThroughMainThenAttach(fastSession, () =>
      Promise.resolve('should-not-run')
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fastResult).toBe('pty-reused')
    expect(fastSession.transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'pty-reused' })
    )

    mocks.storeState.terminalPaneStartsByPaneKey = {
      [PANE_KEY]: { status: 'exited', exitCode: 1 }
    }
    const exitedSession = makeSession({
      deps: {
        ...makeSession().deps,
        restoredLeafId: LEAF_ID,
        restoredPtyIdByLeafId: { [LEAF_ID]: 'pty-reused' }
      }
    })
    const exitedResult = await startPaneThroughMainThenAttach(exitedSession, () =>
      Promise.resolve('should-not-run')
    )
    expect(exitedResult).toBeNull()
    expect(exitedSession.transport.connect).not.toHaveBeenCalled()
    expect(mocks.reportedErrors).toEqual([])
  })

  it('propagates afterMainStart when defersToMainPaneStart resumes a sleeping local pane', async () => {
    mocks.storeState.terminalPaneStartsByPaneKey = { [PANE_KEY]: { status: 'sleeping' } }
    mocks.storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: 'pty-woken' }
    }
    let sawMainStartAttach = false
    const session = makeSession({
      resetFreshSpawnFollowOutput: () => {},
      getSleepingRecordForPane: () => undefined,
      buildColdRestoreAgentResumeStartup: () => null,
      handleReattachResult: vi.fn(() => Promise.resolve(true)),
      settlePaneSerializerAfterReplay: vi.fn(() => Promise.resolve()),
      deps: {
        ...makeSession().deps,
        restoredLeafId: LEAF_ID,
        restoredPtyIdByLeafId: { [LEAF_ID]: 'pty-woken' }
      }
    })
    vi.mocked(session.transport.connect).mockImplementation(() => {
      sawMainStartAttach = Boolean(session.mainStartAttach)
      return Promise.resolve({ id: 'pty-woken', isReattach: true })
    })
    const connect = (): void => {
      if (defersToMainPaneStart(session, connect)) {
        return
      }
      runDeferredSessionReattachChoice(session)
    }

    connect()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(
      mocks.layoutApplyCalls.filter(
        (c) =>
          typeof c.command === 'object' &&
          c.command !== null &&
          'type' in c.command &&
          c.command.type === 'startPane'
      )
    ).toHaveLength(1)
    expect(session.transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'pty-woken',
        verifyPreHandlerExitIncarnation: true
      })
    )
    expect(sawMainStartAttach).toBe(true)
  })
})
