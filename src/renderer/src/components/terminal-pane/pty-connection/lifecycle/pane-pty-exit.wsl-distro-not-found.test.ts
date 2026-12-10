import { describe, expect, it, vi } from 'vitest'
import { findMissingWslDistroTerminalRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { createWslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import { confirmUnregisteredWslDistro } from '@/runtime/hosts/wsl/wsl-distro-unregistered'
import { paneSessionStub as stub } from '../test-fixtures/pane-session-stub'
import { bindPanePtyExit } from './pane-pty-exit'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

vi.mock('@/runtime/hosts/wsl/wsl-distro-unregistered', () => ({
  confirmUnregisteredWslDistro: vi.fn(() => Promise.resolve(true))
}))
vi.mock('@/store', async () => {
  const { paneSessionStub } = await import('../test-fixtures/pane-session-stub')
  const state = paneSessionStub({
    agentStatusByPaneKey: new Map(),
    paneForegroundAgentByPaneKey: {}
  })
  return { useAppStore: { getState: () => state } }
})
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: vi.fn()
}))
vi.mock('@/lib/agent-session/resume/sleeping-agent-pane-ownership', () => ({}))

const PTY = 'pty-1'

async function exitFreshWslPane(output: string, inputAttempted = false) {
  vi.mocked(confirmUnregisteredWslDistro).mockClear()
  const wslDistroNotFound = createWslDistroNotFoundDetector()
  wslDistroNotFound.observe(output)
  const transport = stub({ getPtyId: () => PTY })
  const reportError = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the exit path reads are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1 }),
    agentCompletionCoordinator: stub(),
    predictiveEcho: undefined,
    manager: stub({ getPanes: () => [{}] }),
    deps: stub({
      tabId: 'tab-1',
      isPtyShutdownPending: () => false,
      paneTransportsRef: { current: new Map([[1, transport]]) },
      consumeSuppressedPtyExit: () => false,
      onPtyExitRef: { current: vi.fn() },
      isVisibleRef: { current: true }
    }),
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    lastTerminalInputAt: undefined,
    hadExistingPaneTransportAtConnect: false,
    spawnedFreshPtyId: PTY,
    handledExitPtyId: null,
    processExitStateByPtyId: new Map(),
    currentProcessExitState: { wslDistroNotFound, inputAttempt: { attempted: inputAttempted } },
    projectRuntime: {
      status: 'resolved',
      runtime: {
        kind: 'wsl',
        hostPlatform: 'wsl',
        projectId: 'p1',
        distro: 'Ubuntu',
        reason: 'project-override',
        cacheKey: 'p1:wsl:Ubuntu'
      }
    },
    reportError
  }) as ConnectPanePtySession
  bindPanePtyExit(session)
  session.onExit(PTY, 1)
  // The handler awaits main's confirmation before it reports.
  await new Promise((resolve) => setTimeout(resolve, 0))
  return reportError
}

const REFUSED =
  'There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n'

describe('pane exit after wsl.exe refuses an unregistered distro', () => {
  it('asks main to confirm, then reports the missing-distro refusal', async () => {
    const reportError = await exitFreshWslPane(REFUSED)
    expect(confirmUnregisteredWslDistro).toHaveBeenCalledWith('Ubuntu')
    expect(findMissingWslDistroTerminalRefusal(reportError.mock.calls[0]?.[0] ?? '')).toEqual({
      distro: 'Ubuntu',
      source: 'project-override'
    })
  })

  it('leaves a pane the user typed in, and a shell that started, alone', async () => {
    expect(await exitFreshWslPane(REFUSED, true)).not.toHaveBeenCalled()
    expect(await exitFreshWslPane('user@host:~$ exit\r\n')).not.toHaveBeenCalled()
    expect(confirmUnregisteredWslDistro).not.toHaveBeenCalled()
  })
})
