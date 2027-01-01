// Where a phone hold reaches: Orca's own moves, the line in the preview, and an offline bridge.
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
  registerWslMoveHandlers: (
    _registrar: unknown,
    _path: unknown,
    _main: unknown,
    deps: () => WslMoveDriverDeps
  ) => {
    seen.dialogDeps = deps
  }
}))

import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  wslBridgeOffline
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { registerWslMoveWiring } from './wsl-move-driver-wiring'
import { wslMoveMainPorts } from './wsl-move-main-ports'
import type { PairedDevicesSource } from './wsl-move-phone-hold-online'
import type { RelayedPhoneRegistry } from './wsl-move-relayed-phones'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
})

const paired = { name: '', pairedAt: 0, lastSeenAt: 0 }
const computer: DeviceEntry = { ...paired, deviceId: 'computer', scope: 'runtime' }
const phone: DeviceEntry = {
  ...paired,
  deviceId: 'phone',
  scope: 'mobile',
  parentDeviceId: 'computer'
}
const registryOf = (devices: DeviceEntry[]): RelayedPhoneRegistry => ({
  listDevices: () => devices,
  getDevice: (id) => devices.find(({ deviceId }) => deviceId === id) ?? null,
  isReadable: () => true
})
const register = (pairedDevices: PairedDevicesSource): void =>
  registerWslMoveWiring(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver's ports read only this up front.
    { parts: {} } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registering reads only these parts.
    { parts: { hostMoves: {}, restoredPanes: { startPanesRefusedOffline: () => {} } } } as never,
    pairedDevices,
    wslMoveMainPorts()
  )

it("holds Orca's own moves for a relayed phone, and warns in the dialog's preview", () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  const devices = [computer]
  register({ list: () => registryOf(devices), settled: () => true })
  const now = () => [seen.ports?.presence(), seen.dialogDeps?.().relayedPhonesLoseProjects?.()]
  expect(now()).toEqual(['away', false])
  devices.push(phone)
  expect(now()).toEqual(['relayed-phone', true])
})

// Every start asks before the pairing server has read its list.
it.each([
  ['lists such a phone', registryOf([computer, phone])],
  ['could not be loaded', null]
])('ends an offline run only once the device list %s', (_name, loaded) => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  noteWslBridgeOffline(true)
  let settled = false
  register({ list: () => (settled ? loaded : null), settled: () => settled })
  expect(seen.ports?.presence()).toBe('relayed-phone-unreadable')
  expect(wslBridgeOffline()).toBe(true)
  settled = true
  seen.ports?.presence()
  expect(wslBridgeOffline()).toBe(false)
})
