// The real connector reads the WSL hosts switch, so a connect in flight at switch-off (bridge
// offline) re-checks it after the idle-stop wait. This pins the wiring from the store's setting,
// and what the phone gate passes on to the service.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, removeHandler: () => {} } }))
vi.mock('./wsl-host-service-availability', () => ({ canCreateWslHostService: () => true }))
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    reconcileWslHostBridgePorts: async () => []
  })
)
type ConnectorOptions = { isEnabled?: () => boolean }
const connectorOptions = vi.hoisted((): { current: ConnectorOptions | null } => ({ current: null }))
type GateOptions = {
  reconnectRequested?: (environmentId: string, evenIdleStopped?: boolean) => Promise<boolean>
}
const gateOptions = vi.hoisted((): { current: GateOptions | null } => ({ current: null }))
const reconnectRequested = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../wsl/host-lifecycle/wsl-host-connector', () => ({
  createWslHostConnector: (options: ConnectorOptions) => {
    connectorOptions.current = options
    return {}
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service', () => ({
  WslHostService: class {
    attach() {}
    reconnectRequested = reconnectRequested
    hasServerFiles() {
      return false
    }
    getStatuses() {
      return []
    }
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => null,
  setWslHostService: () => {},
  setWslHostPhoneGate: () => {}
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-phone-reach', () => ({
  WslHostPhoneGate: class {
    constructor(options: GateOptions) {
      gateOptions.current = options
    }
  }
}))
vi.mock('./wsl-host-automation-wake-wiring', () => ({ createWslHostAutomationWake: () => null }))
vi.mock('./wsl-host-launch-wiring', () => ({
  registerWslHostLaunchHandlers: () => {},
  startWslHostServiceThenLaunchConnect: () => {}
}))
vi.mock('./wsl-host-window-broadcast', () => ({
  pushWslHostCapabilityOnNewWorkChange: () => {},
  wslHostWindowPublishers: {}
}))

const { registerWslHostHandlers } = await import('./wsl-host-handlers')

describe('the WSL host wiring', () => {
  it("hands the connector the store's live switch, and the service a reconnect of an idle-stopped host", async () => {
    let settings: { experimentalWslHosts?: boolean } = {}
    await registerWslHostHandlers({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring reads only these store members.
      store: { getSettings: () => settings, onSettingsChanged: () => {} } as never,
      getUserDataPath: () => '/tmp/orca-test-user-data',
      invalidateTransport: () => {}
    })
    const isEnabled = connectorOptions.current?.isEnabled
    expect(isEnabled?.()).toBe(true)
    settings = { experimentalWslHosts: false }
    expect(isEnabled?.()).toBe(false)
    await gateOptions.current?.reconnectRequested?.('wsl:ubuntu', true)
    expect(reconnectRequested).toHaveBeenCalledWith('wsl:ubuntu', true)
  })
})
