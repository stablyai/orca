// #69749: a plain connect made while another waits out an idle-stopped orcad's exit must share
// that connect's replacement, not get the fenced incumbent the manager still names.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'

const manager = vi.hoisted(() => ({
  get: vi.fn(),
  ensure: vi.fn(),
  isConnecting: vi.fn(() => false)
}))
vi.mock('../orcad/wsl-orcad-connection', () => ({
  WslOrcadConnectionManager: class {
    get = manager.get
    ensure = manager.ensure
    isConnecting = manager.isConnecting
  }
}))
const liveness = vi.hoisted(() => ({
  connect: vi.fn(),
  stop: vi.fn(async () => {}),
  dispose: vi.fn(async () => {}),
  noteHolderExit: vi.fn(),
  isSettling: () => false
}))
vi.mock('../orcad/wsl-orcad-liveness-wiring', () => ({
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

  it('hands a joined caller the pending connect rejection instead of hanging', async () => {
    manager.get.mockReturnValue(connection(1))
    liveness.connect.mockRejectedValue(new Error('wake failed'))
    noteWslHostIdleStop('wsl:ubuntu')
    const hosts = connector()

    const first = hosts.connect(DISTRO)
    const joined = hosts.connect(DISTRO)
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })

    await expect(first).rejects.toThrow('wake failed')
    await expect(joined).rejects.toThrow('wake failed')
    expect(liveness.connect).toHaveBeenCalledOnce()
    expect(manager.ensure).not.toHaveBeenCalled()
  })

  it('lets a no-boot caller join a pending booting connect', async () => {
    manager.get.mockReturnValue(connection(1))
    liveness.connect.mockResolvedValue(connection(2))
    noteWslHostIdleStop('wsl:ubuntu')
    const hosts = connector()

    const booting = hosts.connect(DISTRO)
    const noBoot = hosts.connect(DISTRO, { noBoot: true })
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })

    expect((await Promise.all([booting, noBoot])).map((c) => c.pid)).toEqual([2, 2])
    expect(liveness.connect).toHaveBeenCalledOnce()
    // The one connect is the booting one: the joined no-boot caller added no running gate.
    expect(liveness.connect.mock.calls[0][1]).not.toHaveProperty('requireRunning')
    expect(manager.ensure).not.toHaveBeenCalled()
  })

  it('still runs Force/Update on its own rather than joining', async () => {
    manager.get.mockReturnValue(connection(1))
    liveness.connect.mockResolvedValue(connection(2))
    noteWslHostIdleStop('wsl:ubuntu')
    const hosts = connector()

    const first = hosts.connect(DISTRO)
    const forced = hosts.connect(DISTRO, { intent: 'force' })
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })

    await Promise.all([first, forced])
    expect(liveness.connect).toHaveBeenCalledTimes(2)
  })

  it('outside an idle stop keeps returning the live connection', async () => {
    const live = connection(1)
    manager.get.mockReturnValue(live)
    const pending = Promise.withResolvers<WslOrcadConnection>()
    liveness.connect.mockReturnValue(pending.promise)
    const hosts = connector()

    const first = hosts.connect(DISTRO)
    await expect(hosts.connect(DISTRO)).resolves.toBe(live)
    pending.resolve(connection(2))
    await first
  })
})
