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
vi.mock('@/lib/agent-session/resume/sleeping-agent-pane-ownership', () => ({}))

const PTY = 'wt@@106739b0'

function createHiddenMountedSession(options?: { wsl?: boolean }) {
  storeState.terminalLayoutsByTabId = {
    'tab-1': { ptyIdsByLeafId: { 'leaf-1': PTY } }
  }
  let currentPtyId: string | null = PTY
  const transport = stub({ getPtyId: () => currentPtyId })
  const onPtyExit = vi.fn()
  const clearTabPtyId = vi.fn()
  const clearExitedPanePtyLayoutBinding = vi.fn()
  const clearPanePtyFitBinding = vi.fn()
  const spawnColdRestoreAgentResume = vi.fn(() => Promise.resolve('wt@@new'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the exit and reveal paths read are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1, leafId: 'leaf-1' }),
    agentCompletionCoordinator: stub(),
    manager: stub({ getPanes: () => [{}] }),
    deps: stub({
      tabId: 'tab-1',
      isPtyShutdownPending: () => false,
      paneTransportsRef: { current: new Map([[1, transport]]) },
      consumeSuppressedPtyExit: () => false,
      onPtyExitRef: { current: onPtyExit },
      isVisibleRef: { current: false },
      clearTabPtyId
    }),
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    lastTerminalInputAt: undefined,
    hadExistingPaneTransportAtConnect: false,
    spawnedFreshPtyId: null,
    handledExitPtyId: null,
    activePanePtyBinding: PTY,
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
    clearPanePtyFitBinding,
    clearExitedPanePtyLayoutBinding,
    spawnColdRestoreAgentResume
  }) as ConnectPanePtySession
  bindPanePtyExit(session)
  return {
    session,
    onPtyExit,
    clearTabPtyId,
    clearExitedPanePtyLayoutBinding,
    clearPanePtyFitBinding,
    spawnColdRestoreAgentResume,
    clearTransportPtyId: () => {
      currentPtyId = null
    }
  }
}

describe('mounted hidden pane recovery after host_lost exit', () => {
  it('arms reveal cold-restore on local host_lost and clears stale bindings when revealed', () => {
    const ctx = createHiddenMountedSession()

    deliverPtyExitToHandlers({
      ptyId: PTY,
      code: -1,
      hostLost: true,
      primary: (code) => {
        ctx.clearTransportPtyId()
        ctx.session.onExit(PTY, code)
      },
      sidecars: []
    })

    expect(ctx.onPtyExit).toHaveBeenCalledWith(PTY, -1)
    expect(ctx.clearPanePtyFitBinding).toHaveBeenCalledTimes(1)
    expect(ctx.session.restartReplacementPtyId).toBe(PTY)
    expect(ctx.spawnColdRestoreAgentResume).not.toHaveBeenCalled()

    ctx.session.deps.isVisibleRef.current = true
    consumeRestartReplacement(ctx.session)

    expect(ctx.clearExitedPanePtyLayoutBinding).toHaveBeenCalledWith(PTY)
    expect(ctx.clearTabPtyId).toHaveBeenCalledWith('tab-1', PTY)
    expect(ctx.session.activePanePtyBinding).toBeNull()
    expect(ctx.spawnColdRestoreAgentResume).toHaveBeenCalledTimes(1)
  })

  it('does not arm automatic cold-restore for WSL host_lost or non-hostLost unverified exits', () => {
    const wslCtx = createHiddenMountedSession({ wsl: true })
    deliverPtyExitToHandlers({
      ptyId: PTY,
      code: -1,
      hostLost: true,
      primary: (code) => {
        wslCtx.clearTransportPtyId()
        wslCtx.session.onExit(PTY, code)
      },
      sidecars: []
    })
    expect(wslCtx.session.restartReplacementPtyId).toBeNull()

    const unverifiedCtx = createHiddenMountedSession()
    deliverPtyExitToHandlers({
      ptyId: PTY,
      code: -1,
      primary: (code) => {
        unverifiedCtx.clearTransportPtyId()
        unverifiedCtx.session.onExit(PTY, code)
      },
      sidecars: []
    })
    expect(unverifiedCtx.session.restartReplacementPtyId).toBeNull()

    const crashLoopCtx = createHiddenMountedSession()
    crashLoopCtx.session.spawnedFreshPtyId = PTY
    crashLoopCtx.session.hasReceivedPtyOutput = false
    deliverPtyExitToHandlers({
      ptyId: PTY,
      code: -1,
      hostLost: true,
      primary: (code) => {
        crashLoopCtx.clearTransportPtyId()
        crashLoopCtx.session.onExit(PTY, code)
      },
      sidecars: []
    })
    expect(crashLoopCtx.session.restartReplacementPtyId).toBeNull()
  })
})
