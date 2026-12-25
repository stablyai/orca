import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

const storeState: {
  getKnownWorktreeById: () => undefined
  deleteStateByWorktreeId: Record<string, unknown>
  sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
  ptyIdsByTabId: Record<string, string[]>
  terminalPaneResumeOutcomesByPaneKey: Record<string, unknown>
  terminalPaneStartsByPaneKey: Record<string, { status: string }>
  worktreesByRepo: Record<string, unknown[]>
  detectedWorktreesByRepo: Record<string, unknown[]>
  folderWorkspaces: unknown[]
  projectGroups: unknown[]
  repos: unknown[]
  rememberSleepingAgentSession: ReturnType<typeof vi.fn>
} = vi.hoisted(() => ({
  getKnownWorktreeById: () => undefined,
  deleteStateByWorktreeId: {},
  sleepingAgentSessionsByPaneKey: {},
  terminalLayoutsByTabId: {},
  ptyIdsByTabId: {},
  terminalPaneResumeOutcomesByPaneKey: {},
  terminalPaneStartsByPaneKey: {},
  worktreesByRepo: {},
  detectedWorktreesByRepo: {},
  folderWorkspaces: [],
  projectGroups: [],
  repos: [],
  rememberSleepingAgentSession: vi.fn()
}))

const layoutCommands: unknown[] = vi.hoisted(() => [])

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    _worktreeId: string,
    command: unknown,
    handlers: { apply: (result: unknown) => void }
  ) => {
    layoutCommands.push(command)
    handlers.apply({})
    return true
  }
}))
const store = vi.hoisted(() => ({ getState: () => storeState, subscribeKeys: () => () => {} }))
vi.mock('@/store/index', () => ({ useAppStore: store }))
vi.mock('@/store', () => ({ useAppStore: store }))
vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: async () => {}
}))
vi.mock('@/runtime/hosts/connections/resume-host-automatic-restores', () => ({
  canResumeHostAutomaticRestores: async () => false,
  resumeHostAutomaticRestores: async () => {}
}))

import { installSpawnDeferredSleep } from '../spawn/spawn-deferred-sleep'
import {
  installHibernatedPaneWake,
  wakeHibernatedPaneIfArmed
} from '../lifecycle/hibernated-pane-wake'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'
import { startPaneThroughMainThenAttach } from '../spawn/main-pane-start-request'
import { PANE_NOT_LIVE_ERROR } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { SpawnDeferralReason } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'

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
    waitTeardowns: [],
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
    captureTransportOutputCallbacks: (onError: (message: string) => void) => ({
      generation: 1,
      launchContext: {},
      callbacks: {
        onData: () => {},
        onExit: () => {},
        onError,
        onSpawnDeferred: (reason: SpawnDeferralReason) => {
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

  it.each([
    [
      'another conversation',
      { ...SLEEPING_RECORD, providerSession: { key: 'session_id', id: 's-2' } }
    ],
    ['no conversation', null]
  ] as const)(
    'attaches the terminal main woke once its pane records %s (#81038)',
    async (_name, record) => {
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
      session.getSleepingRecordForPane = () => (record ? { paneKey: PANE_KEY, record } : null)
      const wakeHibernated = vi.fn(async () => 'pty-duplicate')
      session.wakeHibernatedAgentPane = wakeHibernated
      storeState.terminalLayoutsByTabId[TAB_ID] = {
        ptyIdsByLeafId: { [LEAF_ID]: PRESERVED_SESSION_ID }
      }

      storeState.terminalPaneStartsByPaneKey = { [PANE_KEY]: { status: 'sleeping' } }
      session.hibernatedWakeTarget = { ptyId: 'pty-slept', record: SLEEPING_RECORD }
      session.consumeHibernatedAgentWake()
      await Promise.resolve()
      expect(connect).not.toHaveBeenCalled()

      storeState.terminalPaneStartsByPaneKey = {}
      session.hibernatedWakeTarget = { ptyId: 'pty-slept', record: SLEEPING_RECORD }
      session.consumeHibernatedAgentWake()
      await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
      expect(connect).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: PRESERVED_SESSION_ID, attachOnlyView: true })
      )
      expect(wakeHibernated).not.toHaveBeenCalled()
    }
  )

  it('starts a held agent pane whose listed terminal ended while Orca was closed (#79786)', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only serializer IPC is read by startDeferredSessionReattach.
    globalThis.window = {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {}
        }
      }
    } as unknown as Window & typeof globalThis
    layoutCommands.length = 0
    const connect = vi.fn(async (opts: { callbacks: { onError: (message: string) => void } }) =>
      opts.callbacks.onError(PANE_NOT_LIVE_ERROR)
    )
    const { session } = makeSession(connect, true)
    const startFailed = vi.fn()
    const ended = vi.fn()
    session.deps.onPtyErrorRef = { current: startFailed }
    session.deps.onPaneProcessDied = ended
    session.resetFreshSpawnFollowOutput = vi.fn()
    session.startFreshColdRestoreAgentResume = () =>
      startPaneThroughMainThenAttach(session, async () => null)
    session.hibernatedWakeTarget = { ptyId: null, record: SLEEPING_RECORD }
    // Launch lists the saved id for the tab although its terminal ended with the last session.
    storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: PRESERVED_SESSION_ID }
    }
    storeState.ptyIdsByTabId[TAB_ID] = [PRESERVED_SESSION_ID]

    session.consumeHibernatedAgentWake()
    await vi.waitFor(() => {
      expect(startFailed.mock.calls).toEqual([])
      expect(ended).toHaveBeenCalledTimes(1)
    })

    // One start: the terminal main then started is gone too, so the pane offers Restart, not a loop.
    expect(layoutCommands).toHaveLength(1)
  })

  it('does not treat a dead persisted layoutPtyId as a live replacement when ptyIdsByTabId is empty', async () => {
    const connect = vi.fn()
    const { session } = makeSession(connect, false)
    const wakeHibernated = vi.fn(async () => 'pty-woken')
    session.wakeHibernatedAgentPane = wakeHibernated
    session.hibernatedWakeTarget = { ptyId: null, record: SLEEPING_RECORD }

    // Preserved dead binding exists in layout, but ptyIdsByTabId has no live PTY.
    storeState.terminalLayoutsByTabId[TAB_ID] = {
      ptyIdsByLeafId: { [LEAF_ID]: PRESERVED_SESSION_ID }
    }
    storeState.ptyIdsByTabId[TAB_ID] = []

    expect(session.consumeHibernatedAgentWake()).toBe(
      'repo::/wt\u0000claude\u0000session_id\u0000s-1'
    )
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
