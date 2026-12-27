// The two places a phone hold reaches: Orca's own moves, and the line in the preview.
import { afterEach, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'

const seen = vi.hoisted(
  (): {
    ports?: WslMoveOrchestratorPorts
    dialogDeps?: () => WslMoveDriverDeps
  } => ({})
)

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', getVersion: () => '1.0.0' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../persistence/moving-wsl-projects/startup/wsl-move-main-registration', () => ({
  ensureWslMoveStartupRegisteredInMain: () => {}
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslHostsGateOpen: () => true
}))
vi.mock('./wsl-move-user-away', () => ({ wslMoveUserPresence: () => 'away' }))
vi.mock('./wsl-move-orchestrator-start', () => ({
  startWslMoveOrchestratorWithHostService: (build: () => unknown) => build()
}))
vi.mock('../../persistence/moving-wsl-projects/wsl-move-orchestrator', () => ({
  WslMoveOrchestrator: class {
    constructor(ports: WslMoveOrchestratorPorts) {
      seen.ports = ports
    }
  }
}))
vi.mock('./wsl-move-handlers', () => ({
  registerWslMoveHandlers: (_path: unknown, _main: unknown, deps: () => WslMoveDriverDeps) => {
    seen.dialogDeps = deps
  }
}))

import { registerWslMoveWiring } from './wsl-move-driver-wiring'

afterEach(() => void vi.useRealTimers())

it("holds Orca's own moves for a relayed phone, and warns in the dialog's preview", () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  const paired = { name: '', pairedAt: 0, lastSeenAt: 0 }
  const devices: DeviceEntry[] = [{ ...paired, deviceId: 'computer', scope: 'runtime' }]
  registerWslMoveWiring(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver's ports read only this up front.
    { parts: {} } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registering reads only this part.
    { parts: { hostMoves: {} } } as never,
    () => ({
      listDevices: () => devices,
      getDevice: (id) => devices.find(({ deviceId }) => deviceId === id) ?? null,
      isReadable: () => true
    })
  )
  const now = () => [seen.ports?.presence(), seen.dialogDeps?.().relayedPhonesLoseProjects?.()]
  expect(now()).toEqual(['away', false])
  devices.push({ ...paired, deviceId: 'phone', scope: 'mobile', parentDeviceId: 'computer' })
  expect(now()).toEqual(['relayed-phone', true])
})
