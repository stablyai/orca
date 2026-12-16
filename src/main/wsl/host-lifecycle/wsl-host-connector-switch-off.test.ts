// Decision 4 with the bridge offline: a connect already waiting out an idle-stopped orcad's exit
// when the WSL hosts switch turns off must not arm a liveness watch once the wait ends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const exitWait = vi.hoisted(() => ({ release: () => {} }))
vi.mock('./wsl-host-idle-stop', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  waitForIdleStoppedOrcadExit: () =>
    new Promise<void>((resolve) => {
      exitWait.release = resolve
    })
}))
const liveness = vi.hoisted(() => ({
  connect: vi.fn(async () => ({ distro: 'Ubuntu' })),
  stop: vi.fn(async () => {}),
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
const { WSL_HOSTS_DISABLED_MESSAGE } = await import('./wsl-host-add-admission')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests } = await import('./wsl-bridge-offline')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let enabled = true
const connector = () =>
  createWslHostConnector({
    userDataPath: '/tmp',
    onChange: () => {},
    hasUserVisibleWork: () => false,
    isKnownDistro: () => true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connect never reads the runtime.
    runtime: {} as never,
    isEnabled: () => enabled
  })

/** Starts a connect, turns the switch off while it waits, then lets the wait end. */
async function connectAcrossSwitchOff(): Promise<unknown> {
  enabled = true
  const connected = connector().connect('Ubuntu')
  enabled = false
  exitWait.release()
  return connected
}

describe('a WSL host connect in flight when the switch turns off', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('re-checks the switch after the idle-stop wait and arms nothing', async () => {
    noteWslBridgeOffline(true)
    await expect(connectAcrossSwitchOff()).rejects.toThrow(WSL_HOSTS_DISABLED_MESSAGE)
    expect(liveness.connect).not.toHaveBeenCalled()
  })

  it('still connects today (gate off): the switch governs new work only', async () => {
    noteWslBridgeOffline(false)
    await expect(connectAcrossSwitchOff()).resolves.toEqual({ distro: 'Ubuntu' })
    expect(liveness.connect).toHaveBeenCalledOnce()
  })
})
