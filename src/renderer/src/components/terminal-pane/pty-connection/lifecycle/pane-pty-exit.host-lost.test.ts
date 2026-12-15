import { describe, expect, it, vi } from 'vitest'
import { deliverPtyExitToHandlers } from '../../pty-transport/delivery/pty-exit-delivery'
import { consumeRestartReplacement } from '../spawn/restart-replacement-on-show'
import { paneSessionStub as stub } from '../test-fixtures/pane-session-stub'
import { bindPanePtyExit } from './pane-pty-exit'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const storeState: {
  terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
  retireAgentStatusProcess: ReturnType<typeof vi.fn>
  clearPaneForegroundAgent: ReturnType<typeof vi.fn>
} = {
  terminalLayoutsByTabId: {},
  retireAgentStatusProcess: vi.fn(),
  clearPaneForegroundAgent: vi.fn()
}

vi.mock('@/store', () => ({
  useAppStore: { getState: () => storeState }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => storeState }
}))
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: vi.fn()
}))
const startDeferredSessionReattachMock = vi.fn()
vi.mock('../reattach/deferred-session-reattach-connect', () => ({
  startDeferredSessionReattach: (...args: unknown[]) => startDeferredSessionReattachMock(...args)
}))
vi.mock('@/lib/agent-session/resume/sleeping-agent-pane-ownership', () => ({}))

const PTY_1 = 'wt@@106739b0'
const PTY_2 = 'wt@@206739b0'

function createHiddenMountedSession(options?: { wsl?: boolean }) {
  storeState.terminalLayoutsByTabId = {
    'tab-1': { ptyIdsByLeafId: { 'leaf-1': PTY_1 } }
  }
  let currentPtyId: string | null = PTY_1
  const transport = stub({ getPtyId: () => currentPtyId })
  const spawnColdRestoreAgentResume = vi.fn(() => Promise.resolve(PTY_2))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the exit and reveal paths read are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1, leafId: 'leaf-1' }),
    agentCompletionCoordinator: stub(),
    predictiveEcho: undefined,
    manager: stub({ getPanes: () => [{}] }),
    deps: stub({
      tabId: 'tab-1',
      isPtyShutdownPending: () => false,
      paneTransportsRef: { current: new Map([[1, transport]]) },
      consumeSuppressedPtyExit: () => false,
      onPtyExitRef: { current: vi.fn() },
      isVisibleRef: { current: false }
    }),
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    lastTerminalInputAt: undefined,
    hadExistingPaneTransportAtConnect: false,
    spawnedFreshPtyId: null,
    handledExitPtyId: null,
    restartReplacementPtyId: null,
    disposed: false,
    processExitStateByPtyId: new Map(),
    currentProcessExitState: { inputAttempt: { attempted: false } },
    projectRuntime: options?.wsl
      ? {
          status: 'resolved',
          runtime: {
            kind: 'wsl',
            hostPlatform: 'wsl',
            projectId: 'p1',
            distro: 'Ubuntu',
            reason: 'project-override',
            cacheKey: 'p1:wsl:Ubuntu'
          }
        }
      : { status: 'resolved', runtime: { kind: 'local', hostPlatform: 'darwin' } },
    spawnColdRestoreAgentResume
  }) as ConnectPanePtySession
  bindPanePtyExit(session)
  return {
    session,
    spawnColdRestoreAgentResume,
    setTransportPtyId: (id: string | null) => {
      currentPtyId = id
    }
  }
}

describe('mounted hidden pane recovery after host_lost exit', () => {
  it('arms reveal cold-restore on local host_lost and rate-limits immediate repeat host_lost', () => {
    const ctx = createHiddenMountedSession()

    deliverPtyExitToHandlers({
      ptyId: PTY_1,
      code: -1,
      hostLost: true,
      primary: (code) => {
        ctx.setTransportPtyId(null)
        ctx.session.onExit(PTY_1, code)
      },
      sidecars: []
    })

    expect(ctx.session.restartReplacementPtyId).toBe(PTY_1)
    expect(ctx.spawnColdRestoreAgentResume).not.toHaveBeenCalled()

    ctx.session.deps.isVisibleRef.current = true
    consumeRestartReplacement(ctx.session)
    expect(ctx.spawnColdRestoreAgentResume).toHaveBeenCalledTimes(1)

    // A second immediate host_lost within cooldown must not spin a respawn loop.
    ctx.setTransportPtyId(PTY_2)
    deliverPtyExitToHandlers({
      ptyId: PTY_2,
      code: -1,
      hostLost: true,
      primary: (code) => {
        ctx.setTransportPtyId(null)
        ctx.session.onExit(PTY_2, code)
      },
      sidecars: []
    })
    expect(ctx.session.restartReplacementPtyId).toBeNull()
  })

  it('does not arm automatic cold-restore for WSL host_lost or non-hostLost unverified exits', () => {
    const wslCtx = createHiddenMountedSession({ wsl: true })
    deliverPtyExitToHandlers({
      ptyId: PTY_1,
      code: -1,
      hostLost: true,
      primary: (code) => {
        wslCtx.setTransportPtyId(null)
        wslCtx.session.onExit(PTY_1, code)
      },
      sidecars: []
    })
    expect(wslCtx.session.restartReplacementPtyId).toBeNull()

    const unverifiedCtx = createHiddenMountedSession()
    deliverPtyExitToHandlers({
      ptyId: PTY_1,
      code: -1,
      primary: (code) => {
        unverifiedCtx.setTransportPtyId(null)
        unverifiedCtx.session.onExit(PTY_1, code)
      },
      sidecars: []
    })
    expect(unverifiedCtx.session.restartReplacementPtyId).toBeNull()
  })

  it('reattaches to an already-persisted host replacement PTY on replacedByRestart instead of freezing', () => {
    startDeferredSessionReattachMock.mockClear()
    const ctx = createHiddenMountedSession()
    const writeInputModeGround = vi.fn()
    ctx.session.writeInputModeGround = writeInputModeGround

    deliverPtyExitToHandlers({
      ptyId: PTY_1,
      code: 0,
      replacedByRestart: true,
      primary: (code) => {
        ctx.setTransportPtyId(null)
        ctx.session.onExit(PTY_1, code)
      },
      sidecars: []
    })

    expect(writeInputModeGround).toHaveBeenCalledTimes(1)
    expect(ctx.session.restartReplacementPtyId).toBe(PTY_1)

    // Host restartAgentPaneInPlace persisted PTY_2 to the leaf before reveal/consume ran.
    storeState.terminalLayoutsByTabId['tab-1'] = { ptyIdsByLeafId: { 'leaf-1': PTY_2 } }
    ctx.session.deps.isVisibleRef.current = true
    consumeRestartReplacement(ctx.session)

    expect(ctx.spawnColdRestoreAgentResume).not.toHaveBeenCalled()
    expect(startDeferredSessionReattachMock).toHaveBeenCalledTimes(1)
    expect(startDeferredSessionReattachMock.mock.calls[0]?.[0]).toBe(ctx.session)
    expect(startDeferredSessionReattachMock.mock.calls[0]?.slice(1)).toEqual([
      PTY_2,
      { afterMainStart: true }
    ])
  })
})
