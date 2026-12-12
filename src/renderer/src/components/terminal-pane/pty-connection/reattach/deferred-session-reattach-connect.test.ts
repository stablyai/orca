import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

const storeState: {
  deleteStateByWorktreeId: Record<string, unknown>
  sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
  ptyIdsByTabId: Record<string, string[]>
  rememberSleepingAgentSession: ReturnType<typeof vi.fn>
} = vi.hoisted(() => ({
  deleteStateByWorktreeId: {},
  sleepingAgentSessionsByPaneKey: {},
  terminalLayoutsByTabId: {},
  ptyIdsByTabId: {},
  rememberSleepingAgentSession: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: async () => {}
}))
vi.mock('@/runtime/hosts/connections/resume-host-automatic-restores', () => ({
  canResumeHostAutomaticRestores: async () => false,
  resumeHostAutomaticRestores: async () => {}
}))

import { TERMINAL_SPAWN_DEFERRED_PREFIX } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { installSpawnDeferredSleep } from '../spawn/spawn-deferred-sleep'
import {
  installHibernatedPaneWake,
  wakeHibernatedPaneIfArmed
} from '../lifecycle/hibernated-pane-wake'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'
import { connectIpcPty } from '../../pty-transport/ipc/ipc-pty-connect'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { createPanePtyBinding } from '../pane-pty-binding'
import {
  signalExplicitTerminalSelection,
  signalWorkspaceActivation
} from '@/lib/workspace/activation/workspace-activation-signal'

const WORKTREE = 'repo::/wt'
const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const PRESERVED_SESSION_ID = 'pty-preserved-1'

const SLEEPING_RECORD: SleepingAgentSessionRecord = {
  paneKey: PANE_KEY,
  tabId: TAB_ID,
  worktreeId: WORKTREE,
  agent: 'claude',
  providerSession: { key: 'session_id', id: 's-1' },
  prompt: '',
  state: 'done',
  origin: 'worktree-sleep',
  capturedAt: 1,
  updatedAt: 1
}

function makeSession(
  connect: ReturnType<typeof vi.fn>,
  visible: boolean,
  paneId = 1,
  leafId = LEAF_ID
) {
  const isVisibleRef = { current: visible }
  const transport = {
    connect,
    getPtyId: () => null,
    isConnected: () => false
  }
  const paneTransportsRef = { current: new Map([[paneId, transport]]) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests the deferral and live-attach state transitions on the session bag.
  const session = {
    pane: { id: paneId, leafId },
    cacheKey: `${TAB_ID}:${leafId}`,
    pendingSpawnKey: `${TAB_ID}:${leafId}`,
    runtimeEnvironmentId: null,
    tabGeneration: 1,
    transportStreamGeneration: 1,
    cols: 80,
    rows: 24,
    disposed: false,
    transport,
    deps: {
      worktreeId: WORKTREE,
      tabId: TAB_ID,
      isVisibleRef,
      paneTransportsRef,
      clearTabPtyId: vi.fn()
    },
    buildColdRestoreAgentResumeStartup: () => ({
      agent: 'claude',
      command: 'claude --resume s-1',
      env: {},
      launchConfig: undefined,
      resumeProviderSession: SLEEPING_RECORD.providerSession,
      resumeOrigin: 'saved',
      resumeSource: { cancelled: false, record: SLEEPING_RECORD },
      launchToken: 'tok-1',
      hasSleepingRecord: true,
      sleepingRecordEntry: { paneKey: PANE_KEY, record: SLEEPING_RECORD }
    }),
    getSleepingRecordForPane: () => ({ paneKey: PANE_KEY, record: SLEEPING_RECORD }),
    mergeStartupEnvWithPaneIdentity: (env: Record<string, string>) => env,
    shouldDeclareHiddenAtSpawn: () => !isVisibleRef.current,
    beginReattachLiveDataDeferral: vi.fn(),
    finishReattachLiveDataDeferral: vi.fn(),
    settlePaneAttachAttempt: vi.fn(),
    reportError: vi.fn(),
    handleReattachResult: vi.fn(async () => true),
    captureTransportOutputCallbacks: () => ({
      generation: 1,
      launchContext: {},
      callbacks: {
        onData: () => {},
        onExit: () => {},
        onError: () => {},
        onSpawnDeferred: (reason: string) => {
          session.pendingSpawnDeferral = reason
        }
      }
    })
  } as unknown as ConnectPanePtySession
  installSpawnDeferredSleep(session)
  installHibernatedPaneWake(session)
  return { session, isVisibleRef }
}

describe('deferred dead-session reattach admission and live-replacement attach', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    storeState.sleepingAgentSessionsByPaneKey = { [PANE_KEY]: SLEEPING_RECORD }
    storeState.terminalLayoutsByTabId = {}
    storeState.ptyIdsByTabId = {}
    vi.clearAllMocks()
  })

  afterEach(() => {
    globalThis.window = originalWindow
    signalWorkspaceActivation()
  })

  it('defers hidden dead-session reattach via spawnIntent and retries the same preserved sessionId as user-resume on reveal', async () => {
    let attempt = 0
    const ptySpawn = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) {
        throw new Error(`${TERMINAL_SPAWN_DEFERRED_PREFIX}paused`)
      }
      return { id: PRESERVED_SESSION_ID }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the IPC pty helpers read by deferred reattach and connectIpcPty are stubbed.
    globalThis.window = {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {},
          settlePaneSerializer: async () => {},
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          spawn: ptySpawn
        }
      }
    } as unknown as Window & typeof globalThis

    let boundPtyId: string | null = null
    let callbacks: Parameters<typeof connectIpcPty>[0]['callbacks'] = {}
    const connect = vi.fn(async (opts: Parameters<typeof connectIpcPty>[0]) =>
      connectIpcPty(opts, {
        transportOptions: {
          cwd: '/repo',
          worktreeId: WORKTREE,
          tabId: TAB_ID,
          leafId: LEAF_ID
        },
        handlers: {
          registerData: () => {},
          registerExit: () => false,
          unregisterAll: () => {},
          unregisterData: () => {},
          clearAccumulatedState: () => {}
        },
        isDestroyed: () => false,
        isExpectedExitCurrent: () => false,
        ownsPtyId: (id) => boundPtyId === id,
        bind: (id) => {
          boundPtyId = id
        },
        isCurrent: (id) => boundPtyId === id,
        setCallbacks: (next) => {
          callbacks = next
        },
        getCallbacks: () => callbacks
      })
    )

    const { session, isVisibleRef } = makeSession(connect, false)
    startDeferredSessionReattach(session, PRESERVED_SESSION_ID)
    await vi.waitFor(() => expect(session.deferredSpawn).not.toBeNull())
    expect(boundPtyId).toBeNull()

    expect(ptySpawn).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        sessionId: PRESERVED_SESSION_ID,
        spawnIntent: 'automatic-restore'
      })
    )

    // Revealing the pane upgrades the retry to user-resume while keeping the original preserved sessionId.
    isVisibleRef.current = true
    session.resumeDeferredSpawnOnReveal()
    await vi.waitFor(() => expect(boundPtyId).toBe(PRESERVED_SESSION_ID))
    expect(ptySpawn).toHaveBeenCalledTimes(2)

    expect(ptySpawn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        sessionId: PRESERVED_SESSION_ID,
        spawnIntent: 'user-resume'
      })
    )
    session.disposeSpawnDeferral()
  })

  it('keeps hidden paired-host deferred retries under automatic-restore admission instead of upgrading to user-resume', async () => {
    let attempt = 0
    const connect = vi.fn(
      async (opts: { callbacks: { onSpawnDeferred?: (r: string) => void } }) => {
        attempt += 1
        if (attempt === 1) {
          opts.callbacks.onSpawnDeferred?.('live_cap')
          return undefined
        }
        return { id: PRESERVED_SESSION_ID }
      }
    )

    const { session } = makeSession(connect, false)
    session.runtimeEnvironmentId = 'remote-env-1'
    startDeferredSessionReattach(session, PRESERVED_SESSION_ID)
    await vi.waitFor(() => expect(session.deferredSpawn).not.toBeNull())

    await session.resumeDeferredSpawn()
    expect(connect).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        sessionId: PRESERVED_SESSION_ID,
        resumeSpawnIntent: 'automatic-restore'
      })
    )
    expect(connect).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        sessionId: PRESERVED_SESSION_ID,
        resumeSpawnIntent: 'automatic-restore'
      })
    )
    session.disposeSpawnDeferral()
  })

  it('reattaches a mounted hibernated pane to a live PTY main already started for mobile instead of double-resuming', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only serializer IPC is read by startDeferredSessionReattach.
    globalThis.window = {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {},
          settlePaneSerializer: async () => {}
        }
      }
    } as unknown as Window & typeof globalThis

    const connect = vi.fn(async (opts: { sessionId?: string }) => ({ id: opts.sessionId }))
    const { session } = makeSession(connect, true)
    const wakeHibernated = vi.fn(async () => 'pty-duplicate')
    session.wakeHibernatedAgentPane = wakeHibernated
    session.hibernatedWakeTarget = { ptyId: PRESERVED_SESSION_ID, record: SLEEPING_RECORD }

    // Mobile materialized the pane on main, reusing the session ID and marking it live in ptyIdsByTabId.
    storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: PRESERVED_SESSION_ID }
    }
    storeState.ptyIdsByTabId[TAB_ID] = [PRESERVED_SESSION_ID]

    expect(session.consumeHibernatedAgentWake()).toBe(
      'repo::/wt\u0000claude\u0000session_id\u0000s-1'
    )
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: PRESERVED_SESSION_ID })
    )
    expect(wakeHibernated).not.toHaveBeenCalled()
  })

  it('wakes only the deliberately selected hibernated pane after a passive reveal', () => {
    const connect = vi.fn()
    const { session, isVisibleRef } = makeSession(connect, false)
    const wakeHibernated = vi.fn(async () => 'pty-woken')
    session.wakeHibernatedAgentPane = wakeHibernated
    session.hibernatedWakeTarget = { ptyId: null, record: SLEEPING_RECORD }

    // Preserved dead binding exists in layout, but ptyIdsByTabId has no live PTY.
    storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: PRESERVED_SESSION_ID }
    }
    storeState.ptyIdsByTabId[TAB_ID] = []

    session.ptySizeReassertion = { ...session.ptySizeReassertion, request: () => {} }
    session.armVisibleRemoteViewportClaim = () => {}
    session.claimPendingVisibleRemoteViewport = () => {}
    session.requestKnownWindowsShiftEnterReconfirmation = () => {}
    session.sampleVisiblePaneForegroundAgent = () => {}
    const binding = createPanePtyBinding(session)
    signalWorkspaceActivation(WORKTREE)
    isVisibleRef.current = true
    binding.noteVisibilityResume()
    signalExplicitTerminalSelection(WORKTREE, 'sibling-tab')
    expect(session.hibernatedWakeTarget?.record).toBe(SLEEPING_RECORD)
    expect(wakeHibernated).not.toHaveBeenCalled()
    signalExplicitTerminalSelection(WORKTREE, TAB_ID)
    signalExplicitTerminalSelection(WORKTREE, TAB_ID)
    expect(wakeHibernated).toHaveBeenCalledTimes(1)
    expect(connect).not.toHaveBeenCalled()
  })

  it('routes sparse live numeric wake targets strictly to the matching pane ID', () => {
    const connect = vi.fn()
    const { session: pane2 } = makeSession(connect, false, 2, LEAF_ID)
    const { session: pane3 } = makeSession(
      connect,
      false,
      3,
      '22222222-2222-4222-8222-222222222222'
    )
    const sharedTransports = new Map([
      [2, pane2.transport],
      [3, pane3.transport]
    ])
    pane2.deps.paneTransportsRef.current = sharedTransports
    pane3.deps.paneTransportsRef.current = sharedTransports
    const wake2 = vi.fn(async () => 'pty-2')
    const wake3 = vi.fn(async () => 'pty-3')
    pane2.wakeHibernatedAgentPane = wake2
    pane3.wakeHibernatedAgentPane = wake3
    pane2.hibernatedWakeTarget = { ptyId: null, record: SLEEPING_RECORD }
    pane3.hibernatedWakeTarget = { ptyId: null, record: SLEEPING_RECORD }

    expect(wakeHibernatedPaneIfArmed(pane3, new Set(), `${TAB_ID}:2`)).toBeNull()
    expect(wake3).not.toHaveBeenCalled()
    expect(wakeHibernatedPaneIfArmed(pane2, new Set(), `${TAB_ID}:2`)).toBe(
      'repo::/wt\u0000claude\u0000session_id\u0000s-1'
    )
    expect(wake2).toHaveBeenCalledTimes(1)
  })
})
