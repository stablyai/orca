// #69749: a plain connect made while another waits out an idle-stopped orcad's exit must share
// that connect's replacement, not get the fenced incumbent the manager still names.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  WslOrcadConnection,
  WslOrcadConnectionDependencies
} from '../orcad/connection/wsl-orcad-connection-types'
import type { WslOrcadStdioBridgeOptions } from '../orcad/wsl-orcad-stdio-bridge'
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'

const manager = vi.hoisted(() => ({
  get: vi.fn(),
  ensure: vi.fn(),
  isConnecting: vi.fn(() => false)
}))
vi.mock('../orcad/connection/wsl-orcad-connection', () => ({
  WslOrcadConnectionManager: class {
    get = manager.get
    ensure = manager.ensure
    isConnecting = manager.isConnecting
    constructor(deps: WslOrcadConnectionDependencies) {
      wired.listen = deps.listen
      wired.recordedDistroId = deps.recordedDistroId
    }
  }
}))
const wired = vi.hoisted(
  (): {
    listen?: WslOrcadConnectionDependencies['listen']
    recordedDistroId?: WslOrcadConnectionDependencies['recordedDistroId']
    bridge?: WslOrcadStdioBridgeOptions
  } => ({})
)
vi.mock('../orcad/wsl-orcad-stdio-bridge', () => ({
  listenWslOrcadStdioBridge: (_transport: unknown, options: WslOrcadStdioBridgeOptions) => {
    wired.bridge = options
  }
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-wsl-host-store', () => ({
  findWslHostDeployment: async (_path: string, id: string) =>
    id === 'wsl:ubuntu' ? { distroId: 'saved-id' } : null
}))
const liveness = vi.hoisted(() => ({
  connect: vi.fn(),
  stop: vi.fn(async () => {}),
  dispose: vi.fn(async () => {}),
  noteHolderExit: vi.fn(),
  noteBridgeRefused: vi.fn(),
  isSettling: () => false
}))
vi.mock('../orcad/liveness/wsl-orcad-liveness-wiring', () => ({
  createWslOrcadLivenessSupervisor: () => liveness
}))
vi.mock('../discovery/wsl-distro-holder', () => ({
  createWslDistroHolder: () => ({ ensureHeld: async () => {} })
}))

const { createWslHostConnector } = await import('./wsl-host-connector')

const DISTRO = 'Ubuntu'

function connection(pid: number): WslOrcadConnection {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connector reads only pid here
  return { distro: DISTRO, environmentId: 'wsl:ubuntu', pid } as unknown as WslOrcadConnection
}

const connector = () =>
  createWslHostConnector({
    userDataPath: '/tmp',
    onChange: () => {},
    hasUserVisibleWork: () => true,
    isKnownDistro: () => true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connect never reads the runtime.
    runtime: {} as never,
    isEnabled: () => true
  })

describe('concurrent connects to an idle-stopped WSL host', () => {
  afterEach(() => {
    withWslHostIdleStop(DISTRO, null, { state: 'ready', census: null })
    vi.clearAllMocks()
  })

  it('share the pending replacement instead of the fenced incumbent', async () => {
    const incumbent = connection(1)
    const replacement = connection(2)
    manager.get.mockReturnValue(incumbent)
    manager.ensure.mockRejectedValue(new Error('bypassed the idle-exit wait'))
    liveness.connect.mockResolvedValue(replacement)
    noteWslHostIdleStop('wsl:ubuntu')
    const hosts = connector()

    const first = hosts.connect(DISTRO)
    const second = hosts.connect(DISTRO)
    // Liveness saw the old orcad exit, which releases the first connect's wait.
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })

    expect((await Promise.all([first, second])).map((c) => c.pid)).toEqual([2, 2])
    expect(liveness.connect).toHaveBeenCalledOnce()
    expect(manager.ensure).not.toHaveBeenCalled()
  })
})

// Without it every connect would skip the check for a replaced distro.
it("gives a connect the host's saved distro id", async () => {
  connector()
  expect(await wired.recordedDistroId?.('wsl:ubuntu')).toBe('saved-id')
})

it("tells the distro's liveness check about a refused bridge", () => {
  connector()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the faked bridge never uses the transport.
  void wired.listen?.({} as never, {
    environmentId: 'wsl:ubuntu',
    distro: DISTRO,
    remotePort: 1,
    localPort: 0,
    label: DISTRO
  })
  wired.bridge?.onRefused?.(5)
  expect(liveness.noteBridgeRefused).toHaveBeenCalledWith(DISTRO, 5)
})
