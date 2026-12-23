import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type * as DistroCatalog from '../discovery/distro-catalog'
import { resolveRunningWslDistros } from '../discovery/wsl-running-distro-cache'
import { WslOrcadBridgeActivity } from './wsl-orcad-bridge-activity'

type BridgeDeps = { openChannel: (conn: unknown, bridge: unknown) => Promise<unknown> }
const mocks = vi.hoisted(() => {
  const captured: { deps?: BridgeDeps } = {}
  return {
    captured,
    openChannel: vi.fn(async () =>
      Object.assign(new EventEmitter(), { close() {}, destroy() {}, writableEnded: false })
    ),
    list: vi.fn(async (): Promise<string[]> => [])
  }
})

vi.mock('../discovery/distro-catalog', async (actual) => ({
  ...(await actual<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(mocks.list, options)
}))
vi.mock('../../managed-server/lifecycle/orcad-stdio-bridge-provider', () => ({
  ORCAD_STDIO_BRIDGE_DEPENDENCIES: {},
  startOrcadStdioBridge: async (_transport: unknown, _options: unknown, deps: BridgeDeps) => {
    mocks.captured.deps = deps
    return { close: () => {} }
  }
}))

const { listenWslOrcadStdioBridge } = await import('./wsl-orcad-stdio-bridge')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  mocks.openChannel.mockClear()
  mocks.list.mockClear()
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
})

it('reuses a recent running list only while a bridge socket proves liveness', async () => {
  const activity = new WslOrcadBridgeActivity()
  const events = activity.events('wsl:ubuntu')
  mocks.list.mockResolvedValue(['Ubuntu'])
  await listenWslOrcadStdioBridge(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge provider is mocked.
    {} as never,
    {
      environmentId: 'wsl:ubuntu',
      distro: 'Ubuntu',
      remotePort: 6768,
      localPort: 0,
      label: 'Ubuntu',
      events
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only openChannel is reached.
    { openChannel: mocks.openChannel } as never
  )
  const dial = () => mocks.captured.deps!.openChannel({}, {})
  await dial()
  await dial()
  expect(mocks.list).toHaveBeenCalledTimes(1)
  expect(mocks.openChannel).toHaveBeenCalledTimes(2)

  for (const result of mocks.openChannel.mock.results) {
    const channel = await result.value
    channel.emit('exit')
  }
  mocks.list.mockResolvedValue([])
  await expect(dial()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(mocks.openChannel).toHaveBeenCalledTimes(2)
})

it('reads the list when the live bridges died in a stall and their exits are still queued', async () => {
  const activity = new WslOrcadBridgeActivity()
  mocks.list.mockResolvedValue(['Ubuntu'])
  await listenWslOrcadStdioBridge(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge provider is mocked.
    {} as never,
    {
      environmentId: 'wsl:ubuntu',
      distro: 'Ubuntu',
      remotePort: 6768,
      localPort: 0,
      label: 'Ubuntu',
      events: activity.events('wsl:ubuntu')
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only openChannel is reached.
    { openChannel: mocks.openChannel } as never
  )
  const dial = () => mocks.captured.deps!.openChannel({}, {})
  await dial()
  const live = await mocks.openChannel.mock.results[0].value
  // `wsl --terminate` while the main thread was blocked: the bridge's exit lands after the next dial asks.
  setImmediate(() => live.emit('exit'))
  mocks.list.mockResolvedValue([])
  await expect(dial()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(mocks.openChannel).toHaveBeenCalledTimes(1)
})

// A bridge script exits 0 on its own (orcad closed the socket), and a pane close may SIGKILL its
// wsl.exe after the grace: neither costs a read per close. A terminate ends the guest's output
// first, and the listener's teardown closes the channel before the exit arrives: still a kill.
it.each([
  ['killed under it (wsl.exe exits 1), reads the list', 1, 'never', 'refused'],
  ['killed under it by a signal, reads the list', null, 'never', 'refused'],
  [
    'killed, its output ended and closed before the exit, reads the list',
    1,
    'after-end',
    'refused'
  ],
  ['ended by its own script (exit 0), still trusts the other', 0, 'never', 'opened'],
  ['closed by the desktop, then killed (exit 1), still trusts the other', 1, 'first', 'opened'],
  ['closed by the desktop, then killed by signal, still trusts the other', null, 'first', 'opened']
] as const)('one of several live bridges %s', async (_case, code, closed, outcome) => {
  const activity = new WslOrcadBridgeActivity()
  mocks.list.mockResolvedValue(['Ubuntu'])
  await listenWslOrcadStdioBridge(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge provider is mocked.
    {} as never,
    {
      environmentId: 'wsl:debian',
      distro: 'Debian',
      remotePort: 6768,
      localPort: 0,
      label: 'Debian',
      events: activity.events('wsl:debian')
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only openChannel is reached.
    { openChannel: mocks.openChannel } as never
  )
  mocks.list.mockResolvedValue(['Debian'])
  const dial = () => mocks.captured.deps!.openChannel({}, {})
  await dial()
  await dial()
  const killed = await mocks.openChannel.mock.results[0].value
  // The first bridge's exit lands; on a terminate the other's is still on its way.
  if (closed === 'after-end') {
    killed.emit('end')
  }
  if (closed !== 'never') {
    killed.close()
  }
  setImmediate(() => killed.emit('exit', code, null))
  mocks.list.mockResolvedValue([])
  const dialed = await dial().then(
    () => 'opened',
    (error: { code?: string }) => (error.code === 'WSL_DISTRO_STOPPED' ? 'refused' : 'failed')
  )
  expect(dialed).toBe(outcome)
})
