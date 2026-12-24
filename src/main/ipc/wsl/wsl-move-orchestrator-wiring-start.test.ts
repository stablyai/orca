// The start port hands the orchestrator's stillWanted to the driver as its last check before the
// pause, so a user back by then stops Orca's own move with nothing slept.
import { describe, expect, it, vi } from 'vitest'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { setWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { registerWslMoveOrchestrator } from './wsl-move-orchestrator-wiring'

const state = vi.hoisted(
  (): { ports: WslMoveOrchestratorPorts | null; driverDeps: WslMoveDriverDeps | null } => ({
    ports: null,
    driverDeps: null
  })
)

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test-user-data', getVersion: () => '0.0.0' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../window/app-window-registry', () => ({
  fullAppWindows: () => [],
  mainWindowWebContents: () => null
}))
vi.mock('../../window/app-window-routing', () => ({
  sendToMainWindow: () => false
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => true,
  wslHostsOptedIn: () => true,
  wslHostsAcceptNewWork: () => true
}))
vi.mock('./wsl-move-orchestrator-slept-panes', () => ({
  answerWslMoveSleptPanes: () => {},
  noteWslMoveSleptPanesAnswerer: () => {},
  requestSleptPanes: async () => []
}))
vi.mock('../../persistence/moving-wsl-projects/wsl-move-driver', () => ({
  moveProjectsToWslHost: async (deps: WslMoveDriverDeps) => {
    state.driverDeps = deps
    return { outcome: 'refused', code: 'wsl_move_cancelled' }
  }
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
    trigger() {
      return Promise.resolve()
    }
  }
}))

describe("the orchestrator's start port", () => {
  it('passes stillWanted to the driver as its check right before the pause', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: construction reads only these two members.
    const store = {
      getSettings: () => ({ experimentalWslHosts: true }),
      onSettingsChanged: () => () => {}
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the move reads only these before the mocked driver.
    const deps = {
      progress: () => {},
      now: () => new Date(0),
      quiesce: { sleepWorkspaces: async () => ({ failedWorktreeIds: [] }) }
    } as unknown as WslMoveDriverDeps
    registerWslMoveOrchestrator(store, () => deps)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only these two members.
    setWslHostService({
      getStatuses: () => [],
      onStatusesChanged: () => () => {}
    } as never)
    const stillWanted = vi.fn(() => true)
    await state.ports?.start('Ubuntu', stillWanted, {}, 'auto')
    expect(state.driverDeps?.mayPause).toBe(stillWanted)
  })
})
