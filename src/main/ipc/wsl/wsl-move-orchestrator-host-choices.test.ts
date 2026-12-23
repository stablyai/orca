// What the user chose for a host decides whether a waiting move's own checks may connect it, and
// turning WSL hosts back on lets those checks go on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

const state = vi.hoisted((): { ports: WslMoveOrchestratorPorts | null; resumed: number } => ({
  ports: null,
  resumed: 0
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test-user-data', getVersion: () => '0.0.0' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../window/app-window-registry', () => ({
  fullAppWindows: () => [],
  mainWindowWebContents: () => null
}))
vi.mock('../../window/app-window-routing', () => ({ sendToMainWindow: () => false }))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => true,
  wslMoveAutoStartsEnabled: (settings: { experimentalWslHosts?: boolean }) =>
    settings.experimentalWslHosts !== false,
  wslHostsAcceptNewWork: () => true
}))
vi.mock('./wsl-move-host-connect', () => ({ wslHostRemovalPending: async () => false }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  readSettledConfirmedRunningWslDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
}))
vi.mock('../../persistence/moving-wsl-projects/wsl-move-driver', () => ({
  moveProjectsToWslHost: vi.fn()
}))
vi.mock('../../persistence/moving-wsl-projects/wsl-move-orchestrator', () => ({
  WslMoveOrchestrator: class {
    choicesLoaded = true
    constructor(ports: WslMoveOrchestratorPorts) {
      state.ports = ports
    }
    list() {
      return []
    }
    recheckMovedDistros() {
      return Promise.resolve()
    }
    resumeWaits() {
      state.resumed += 1
    }
  }
}))

// The orchestrator is built once per module instance, and a worker shares modules between files.
vi.resetModules()
const { defaultWslOrcadEnvironmentId } = await import('../../wsl/orcad/wsl-orcad-deploy')
const { setWslHostService } = await import('../../wsl/host-lifecycle/wsl-host-service-instance')
const { clearRuntimeEnvironmentManualDisconnect, markRuntimeEnvironmentManuallyDisconnected } =
  await import('../runtime-environments/connectivity/runtime-environment-manual-disconnect')
const { registerWslMoveOrchestrator } = await import('./wsl-move-orchestrator-wiring')

const environmentId = defaultWslOrcadEnvironmentId('Ubuntu')
const settings = { experimentalWslHosts: true }
let settingsChanged: (updates: object) => void = () => {}
let connectOnLaunch: boolean | undefined
let hostState = 'idle'
const connect = vi.fn(async () => {
  hostState = 'ready'
})

registerWslMoveOrchestrator(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring reads only these two members here.
  {
    getSettings: () => settings,
    onSettingsChanged: (listener: (updates: object) => void) => {
      settingsChanged = listener
    }
  } as never,
  () => {
    throw new Error('driver not used')
  }
)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ports read only these members.
setWslHostService({
  getStatuses: () => [{ environmentId, distro: 'Ubuntu', state: hostState }],
  onStatusesChanged: () => () => {},
  recordForEnvironment: async () => ({ connectOnLaunch }),
  connect
} as never)

describe("a waiting move's own check", () => {
  beforeEach(() => {
    hostState = 'idle'
    connectOnLaunch = undefined
    connect.mockClear()
  })
  afterEach(() => clearRuntimeEnvironmentManualDisconnect(environmentId))

  it('leaves a host the user disconnected alone, even one still up', async () => {
    markRuntimeEnvironmentManuallyDisconnected(environmentId)
    expect(await state.ports?.prepareHost('Ubuntu', () => true, true)).toBe('failed')
    hostState = 'ready'
    expect(state.ports?.isHostReady('Ubuntu')).toBe(false)
    expect(await state.ports?.prepareHost('Ubuntu', () => true, false)).toBe('failed')
    expect(connect).not.toHaveBeenCalled()
    clearRuntimeEnvironmentManualDisconnect(environmentId)
    expect(state.ports?.isHostReady('Ubuntu')).toBe(true)
  })

  it('connects a host set not to connect at launch only when the user opened its project', async () => {
    connectOnLaunch = false
    expect(await state.ports?.prepareHost('Ubuntu', () => true, true)).toBe('failed')
    expect(connect).not.toHaveBeenCalled()
    expect(await state.ports?.prepareHost('Ubuntu', () => true, false)).toBe('ready')
  })

  it('goes on when the WSL hosts setting is turned back on, and not when it is turned off', () => {
    settings.experimentalWslHosts = false
    settingsChanged({ experimentalWslHosts: false })
    expect(state.resumed).toBe(0)
    settings.experimentalWslHosts = true
    settingsChanged({ experimentalWslHosts: true })
    expect(state.resumed).toBe(1)
  })
})
