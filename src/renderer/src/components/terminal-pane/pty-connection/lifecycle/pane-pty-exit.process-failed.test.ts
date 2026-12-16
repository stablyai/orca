import { describe, expect, it, vi } from 'vitest'
import { paneSessionStub as stub } from '../test-fixtures/pane-session-stub'
import { bindPanePtyExit } from './pane-pty-exit'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const storeState = {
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
vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => null
}))

const PTY_ID = 'pty-failed-shell'

function makeMainOwnedPaneSession() {
  const onPaneProcessDied = vi.fn()
  const onPtyExit = vi.fn()
  const transport = stub({ getPtyId: () => PTY_ID })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the exit path reads are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1, leafId: 'leaf-1' }),
    agentCompletionCoordinator: stub(),
    predictiveEcho: undefined,
    manager: stub({ getPanes: () => [{}], setPaneGpuRendering: vi.fn() }),
    deps: stub({
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      isPtyShutdownPending: () => false,
      paneTransportsRef: { current: new Map([[1, transport]]) },
      consumeSuppressedPtyExit: () => false,
      clearTabPtyId: vi.fn(),
      clearRuntimePaneTitle: vi.fn(),
      setCacheTimerStartedAt: vi.fn(),
      onPtyExitRef: { current: onPtyExit },
      onPaneProcessDied,
      isVisibleRef: { current: true }
    }),
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    lastTerminalInputAt: 1,
    hadExistingPaneTransportAtConnect: false,
    spawnedFreshPtyId: PTY_ID,
    handledExitPtyId: null,
    processExitStateByPtyId: new Map(),
    currentProcessExitState: {
      inputAttempt: { attempted: false },
      startup: { command: 'bash' }
    },
    projectRuntime: undefined
  }) as ConnectPanePtySession
  bindPanePtyExit(session)
  return { session, onPaneProcessDied, onPtyExit }
}

describe('main-owned exited pane recovery', () => {
  it('keeps a failed terminal on its process-exit card instead of closing the retained pane', () => {
    const { session, onPaneProcessDied, onPtyExit } = makeMainOwnedPaneSession()

    session.onExit(PTY_ID, 1)

    expect(onPaneProcessDied).toHaveBeenCalledWith({
      paneId: 1,
      exitCode: 1,
      startup: { command: 'bash' },
      reason: 'process-failed'
    })
    expect(onPtyExit).not.toHaveBeenCalled()
  })
})
