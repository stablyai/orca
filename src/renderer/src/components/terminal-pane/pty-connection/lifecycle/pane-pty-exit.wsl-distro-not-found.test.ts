import { describe, expect, it, vi } from 'vitest'
import { findMissingWslDistroTerminalRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { createWslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import { forgetUnregisteredWslDistro } from '@/runtime/hosts/wsl/wsl-distro-unregistered'
import { bindPanePtyExit } from './pane-pty-exit'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

vi.mock('@/runtime/hosts/wsl/wsl-distro-unregistered', () => ({
  forgetUnregisteredWslDistro: vi.fn(() => Promise.resolve())
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => stub() } }))
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: vi.fn()
}))
vi.mock('@/lib/agent-session/resume/sleeping-agent-pane-ownership', () => ({}))

// Every member not named is a no-op function, so the exit path runs without a real pane.
function stub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const fns = new Map<PropertyKey, unknown>()
  return new Proxy(overrides, {
    get: (target, key) => {
      if (typeof key === 'string' && key in target) {
        return target[key]
      }
      if (key === 'then') {
        return undefined
      }
      if (!fns.has(key)) {
        fns.set(key, vi.fn())
      }
      return fns.get(key)
    }
  })
}

const PTY = 'pty-1'

function exitFreshWslPane(output: string, exitCode: number): ReturnType<typeof vi.fn> {
  const wslDistroNotFound = createWslDistroNotFoundDetector()
  wslDistroNotFound.observe(output)
  const transport = stub({ getPtyId: () => PTY })
  const reportError = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the exit path reads are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1 }),
    agentCompletionCoordinator: stub(),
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
    currentProcessExitState: { wslDistroNotFound, inputAttempt: { attempted: false } },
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
  session.onExit(PTY, exitCode)
  return reportError
}

describe('pane exit after wsl.exe refuses an unregistered distro', () => {
  it('reports the missing-distro refusal and forgets the distro', () => {
    const reportError = exitFreshWslPane(
      'There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n',
      1
    )
    expect(findMissingWslDistroTerminalRefusal(reportError.mock.calls[0]?.[0] ?? '')).toEqual({
      distro: 'Ubuntu',
      source: 'project-override'
    })
    expect(forgetUnregisteredWslDistro).toHaveBeenCalledWith('Ubuntu')
  })

  it('reports nothing for a shell that started and exited', () => {
    expect(exitFreshWslPane('user@host:~$ exit\r\n', 1)).not.toHaveBeenCalled()
  })
})
