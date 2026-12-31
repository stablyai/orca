import { expect, it, vi } from 'vitest'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  noteWslDistroMayHaveStopped,
  type WslRunningDistrosRead
} from '../../discovery/wsl-background-distro-gate'
import type { WslGuestIdentity } from '../../execution/wsl-guest-process-identity'
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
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

type ConnectingHost = {
  state: { boot: number; port: 'ready' | 'refused' }
  supervisor: WslOrcadLivenessSupervisor
}

/** A connected distro that runs `boot`, or is stopped while `boot` is 0. */
async function connectedDistro(whileConnecting?: (host: ConnectingHost) => void) {
  const state: { boot: number; orcad: number; port: 'ready' | 'refused'; retired: boolean } = {
    boot: 1,
    orcad: 1,
    port: 'ready',
    retired: false
  }
  const published: WslOrcadConnectionStatus['state'][] = []
  const ensure = vi.fn(async () => CONNECTION)
  const deferUntilRunning = vi.fn((_distro: string, _key: string, _task: () => unknown) => {})
  const readRunning = vi.fn(async (): Promise<WslRunningDistrosRead> => ({
    status: 'confirmed',
    distros: state.boot > 0 ? ['Ubuntu'] : []
  }))
  const readIdentity = vi.fn(async (): Promise<WslGuestIdentity | null> => ({
    distroInstance: `boot-${state.boot}`,
    orcad: `orcad-${state.boot}-${state.orcad}`
  }))
  const supervisor: WslOrcadLivenessSupervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure,
      get: () => (state.retired ? null : CONNECTION),
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {
        state.retired = true
      }
    },
    readRunning,
    readIdentity,
    openWatch: async () => ({
      signal: state.port,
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
  if (whileConnecting) {
    // The stop kills the read of who orcad is.
    readIdentity.mockImplementationOnce(async () => {
      whileConnecting({ state, supervisor })
      return null
    })
  }
  await supervisor.connect('Ubuntu')
  ensure.mockClear()
  return { state, published, ensure, deferUntilRunning, readRunning, supervisor }
}

/** The distro restarts without the watch hearing an exit, then orcad's port refuses a bridge. */
async function refuseAfterRestart(bridgeOpened: 'before-stop' | 'after-stop') {
  const { state, published, ensure, deferUntilRunning, supervisor } = await connectedDistro()
  state.boot = 2
  const before = performance.now()
  noteWslDistroMayHaveStopped('Ubuntu')
  const openedAt = bridgeOpened === 'before-stop' ? before : performance.now() + 1
  supervisor.noteBridgeRefused('Ubuntu', openedAt)
  await vi.waitFor(() => expect(['ready', 'distro-stopped']).toContain(published.at(-1)))
  await supervisor.dispose()
  return {
    published,
    reconnects: ensure.mock.calls.length,
    retired: state.retired,
    deferUntilRunning
  }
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

it('stays disconnected when the stop came before the connect knew which orcad it reached', async () => {
  const { published, ensure, supervisor } = await connectedDistro((host) => {
    const openedAt = performance.now()
    noteWslDistroMayHaveStopped('Ubuntu')
    host.state.boot = 2
    host.state.port = 'refused'
    host.supervisor.noteBridgeRefused('Ubuntu', openedAt)
  })
  await vi.waitFor(() => expect(published).toEqual(['distro-stopped']))
  expect(ensure).not.toHaveBeenCalled()
  await supervisor.dispose()
})

it('reconnects to a distro that something else started again', async () => {
  const { published, reconnects } = await refuseAfterRestart('after-stop')
  expect(published.at(-1)).toBe('ready')
  expect(reconnects).toBe(1)
})

it('reconnects to a server that only restarted, though a stop was suspected meanwhile', async () => {
  const { state, published, ensure, supervisor } = await connectedDistro()
  const openedAt = performance.now()
  noteWslDistroMayHaveStopped('Ubuntu')
  state.orcad = 2
  supervisor.noteBridgeRefused('Ubuntu', openedAt)
  await vi.waitFor(() => expect(['ready', 'distro-stopped']).toContain(published.at(-1)))
  expect(published.at(-1)).toBe('ready')
  expect(ensure).toHaveBeenCalledOnce()
  await supervisor.dispose()
})

it('reconnects after a refusal that was explained: orcad answered, or the distro was seen stopped', async () => {
  const { state, published, ensure, deferUntilRunning, supervisor } = await connectedDistro()
  supervisor.noteBridgeRefused('Ubuntu', performance.now())
  await vi.waitFor(() => expect(supervisor.isSettling('Ubuntu')).toBe(false))
  noteWslDistroMayHaveStopped('Ubuntu')
  state.boot = 2
  supervisor.noteBridgeRefused('Ubuntu', performance.now() + 1)
  await vi.waitFor(() => expect(published.at(-1)).toBe('ready'))
  expect(ensure).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(supervisor.isSettling('Ubuntu')).toBe(false))

  const openedAt = performance.now()
  noteWslDistroMayHaveStopped('Ubuntu')
  state.boot = 0
  supervisor.noteBridgeRefused('Ubuntu', openedAt)
  await vi.waitFor(() => expect(deferUntilRunning).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(supervisor.isSettling('Ubuntu')).toBe(false))
  state.boot = 3
  deferUntilRunning.mock.calls[0]![2]()
  await vi.waitFor(() => expect(ensure).toHaveBeenCalledTimes(2))
  await supervisor.dispose()
})

it('checks again after a refusal that came while an older check was reading', async () => {
  const { state, published, readRunning, supervisor } = await connectedDistro()
  let answer = (_read: WslRunningDistrosRead): void => {}
  readRunning.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  supervisor.noteBridgeRefused('Ubuntu', performance.now())
  supervisor.noteBridgeRefused('Ubuntu', performance.now())
  readRunning.mockImplementationOnce(async () => {
    state.boot = 0
    return { status: 'confirmed', distros: [] }
  })
  // Read before the second refusal: orcad still answers.
  answer({ status: 'confirmed', distros: ['Ubuntu'] })
  await vi.waitFor(() => expect(published.at(-1)).toBe('distro-stopped'))
  await supervisor.dispose()
})
