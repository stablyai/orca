import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  initDaemonPtyProviderMock,
  resolveTerminalSpawnAdmissionModeMock,
  restartLocalTerminalsAfterElevationMock,
  agentHookServerStartMock,
  mainProcessStateMock
} = vi.hoisted(() => ({
  initDaemonPtyProviderMock: vi.fn(async () => {}),
  resolveTerminalSpawnAdmissionModeMock: vi.fn(() => 'enforce' as const),
  restartLocalTerminalsAfterElevationMock: vi.fn(async () => {}),
  agentHookServerStartMock: vi.fn(async () => {}),
  mainProcessStateMock: {
    isServeMode: false,
    devAgentHookEndpointNamespace: undefined,
    store: null,
    core: {
      codexRuntimeHome: null,
      codexSessionMigration: null,
      runtime: null,
      pluginService: null
    }
  }
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: vi.fn(() => '/tmp/userData'),
    getVersion: vi.fn(() => '1.4.214')
  }
}))
vi.mock('../../provider-process/provider-process-spawn', () => ({
  installProviderProcessHost: vi.fn()
}))
vi.mock('../../provider-relay/app-provider-relays', () => ({
  installProviderRelayRoute: vi.fn()
}))
vi.mock('../../codex/history/backfill/desktop-codex-session-migration', () => ({
  recordCodexMigrationPtySpawn: vi.fn()
}))
vi.mock('../../telemetry/classify-error', () => ({
  classifyError: vi.fn(() => ({}))
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn()
}))
vi.mock('../../ipc/pty/pane/key-state', () => ({
  getPtyIdForPaneKey: vi.fn()
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: vi.fn(() => null),
  getDaemonEndpointFacts: vi.fn(() => null),
  getProviderProcessHostClient: vi.fn(() => null),
  getProviderRelayHostClient: vi.fn(() => null),
  getProviderRelayHostClients: vi.fn(() => []),
  listLiveDaemonPtyIds: vi.fn(async () => null)
}))
vi.mock('../../daemon/observability/daemon-adoption-telemetry-event', () => ({
  reportDaemonPtyCwdVerdict: vi.fn()
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-init', () => ({
  initDaemonPtyProvider: initDaemonPtyProviderMock
}))
vi.mock('../../daemon/admission/terminal-spawn-admission-mode', () => ({
  resolveTerminalSpawnAdmissionMode: resolveTerminalSpawnAdmissionModeMock
}))
vi.mock('../../codex/configuration/homes/codex-pane-account-registry', () => ({
  hasAnyRecordedLegacyWslCodexPane: vi.fn(() => false),
  hasRecordedManagedHostCodexPane: vi.fn(() => false),
  reconcileCodexPaneAccountsWithLivePtys: vi.fn()
}))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: {
    setTmuxManagedPtyResolver: vi.fn(),
    setTransportInterferenceListener: vi.fn(),
    start: agentHookServerStartMock
  }
}))
vi.mock('../../agent-hooks/observations/local-tmux-managed-pty', () => ({
  createLocalTmuxManagedPtyResolver: vi.fn(() => vi.fn())
}))
vi.mock('../../agent-hooks/observations/local-hook-root-evidence', () => ({
  installLocalHookRootEvidence: vi.fn(() => vi.fn())
}))
vi.mock('../../agent-hooks/observations/restored-status-dead-terminal-sweep', () => ({
  indexPersistedPaneKeyPtyIds: vi.fn(() => new Map()),
  resolveAgentWorkspaceExecutionHostId: vi.fn(),
  retireRestoredStatusesWithDeadTerminals: vi.fn(async () => {})
}))
vi.mock('../diagnostics/startup-diagnostics', () => ({
  logStartupMilestone: vi.fn()
}))
vi.mock('../main-process-state', () => ({
  mainProcessState: mainProcessStateMock
}))
vi.mock('../../windows/windows-administrator-restart', () => ({
  restartLocalTerminalsAfterElevation: restartLocalTerminalsAfterElevationMock
}))

import { startTerminalRuntimeStartupServices } from './main-process-pty-startup'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true
  })
}

beforeEach(() => {
  initDaemonPtyProviderMock.mockClear()
  resolveTerminalSpawnAdmissionModeMock.mockClear()
  restartLocalTerminalsAfterElevationMock.mockClear()
  agentHookServerStartMock.mockClear()
  mainProcessStateMock.isServeMode = false
})

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
})

describe('startTerminalRuntimeStartupServices daemon recycle policy', () => {
  it.each(['win32', 'linux', 'darwin'] as const)(
    'passes recycleStaleDaemonOnEveryPlatform: true on %s desktop',
    async (platform) => {
      setPlatform(platform)
      const services = startTerminalRuntimeStartupServices()
      await services.localPtyReady

      expect(initDaemonPtyProviderMock).toHaveBeenCalledTimes(1)
      expect(initDaemonPtyProviderMock).toHaveBeenCalledWith(expect.any(AbortSignal), {
        macosLoginSessionWatch: platform === 'darwin',
        recycleStaleDaemonOnEveryPlatform: true,
        spawnAdmission: 'enforce'
      })
    }
  )

  it('disables macosLoginSessionWatch in serve mode while retaining stale-daemon recycling', async () => {
    setPlatform('darwin')
    mainProcessStateMock.isServeMode = true

    const services = startTerminalRuntimeStartupServices()
    await services.localPtyReady

    expect(initDaemonPtyProviderMock).toHaveBeenCalledWith(expect.any(AbortSignal), {
      macosLoginSessionWatch: false,
      recycleStaleDaemonOnEveryPlatform: true,
      spawnAdmission: 'enforce'
    })
  })
})
