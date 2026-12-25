import { expect, it, vi } from 'vitest'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'

const CONNECTION: WslOrcadConnection = {
  distro: 'Ubuntu',
  environmentId: 'wsl:ubuntu',
  localPort: 4000,
  remotePort: 5000,
  fullVersion: '1.0.0',
  pid: 1,
  linuxUser: null,
  defaultLinuxUser: null,
  pairingOffer: '',
  deferredUpdate: null,
  close: async () => {}
}

/** The distro restarts without the watch hearing an exit, then orcad's port refuses a bridge. */
async function refuseAfterRestart(bridgeOpened: 'before-stop' | 'after-stop') {
  let boot = 1
  let retired = false
  const published: WslOrcadConnectionStatus['state'][] = []
  const ensure = vi.fn(async () => CONNECTION)
  const deferUntilRunning = vi.fn()
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure,
      get: () => (retired ? null : CONNECTION),
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {
        retired = true
      }
    },
    readRunning: async () => ({ status: 'confirmed', distros: ['Ubuntu'] }),
    readIdentity: async () => ({ distroInstance: `boot-${boot}`, orcad: `orcad-${boot}` }),
    openWatch: async () => ({
      signal: 'ready',
      onExit: () => {},
      close: () => {},
      proving: () => false
    }),
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => true,
    deferUntilRunning,
    schedule: (delayMs, task) => {
      const timer = delayMs < 30_000 ? setTimeout(task, 0) : undefined
      return { cancel: () => clearTimeout(timer) }
    }
  })
  await supervisor.connect('Ubuntu')
  ensure.mockClear()
  boot = 2
  const before = performance.now()
  noteWslDistroMayHaveStopped('Ubuntu')
  const openedAt = bridgeOpened === 'before-stop' ? before : performance.now() + 1
  supervisor.noteBridgeRefused('Ubuntu', openedAt)
  await vi.waitFor(() => expect(['ready', 'distro-stopped']).toContain(published.at(-1)))
  await supervisor.dispose()
  return { published, reconnects: ensure.mock.calls.length, retired, deferUntilRunning }
}

it('stays disconnected when its own bridge may have restarted a distro the user stopped', async () => {
  const { published, reconnects, retired, deferUntilRunning } =
    await refuseAfterRestart('before-stop')
  expect(published).toEqual(['distro-stopped'])
  expect(reconnects).toBe(0)
  expect(retired).toBe(true)
  // The distro still runs, so waiting for a running one would reconnect at once.
  expect(deferUntilRunning).not.toHaveBeenCalled()
})

it('reconnects to a distro that something else started again', async () => {
  const { published, reconnects } = await refuseAfterRestart('after-stop')
  expect(published.at(-1)).toBe('ready')
  expect(reconnects).toBe(1)
})
