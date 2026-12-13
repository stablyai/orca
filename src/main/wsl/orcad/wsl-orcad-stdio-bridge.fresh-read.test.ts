// E9: each socket the loopback bridge accepts spawns wsl.exe, which boots a stopped distro. A
// redial just after a stop (idle, 1012, 1006, or one the user started) must see the stop: the
// bridge reads the running list now, never a "running" answer trusted from the last 15 s.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type BridgeDeps = { openChannel: (conn: unknown, bridge: unknown) => Promise<unknown> }
const mocks = vi.hoisted(() => {
  const captured: { deps?: BridgeDeps } = {}
  return {
    captured,
    openChannel: vi.fn(async () => ({})),
    // A "running" list read 5 s ago; the distro has stopped since.
    readRunningState: vi.fn(async (_distro: string, options: { startedAfter?: number } = {}) =>
      options.startedAfter !== undefined && options.startedAfter <= performance.now() - 5_000
        ? 'running'
        : 'stopped'
    )
  }
})

vi.mock('../discovery/wsl-background-distro-gate', async (actual) => ({
  ...(await actual<object>()),
  readWslDistroRunningState: mocks.readRunningState,
  wasWslDistroWokenSince: () => false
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
  mocks.readRunningState.mockClear()
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
})

it('reads the running list fresh before each bridged dial, and spawns nothing for a stopped distro', async () => {
  await listenWslOrcadStdioBridge(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge provider is mocked.
    {} as never,
    {
      environmentId: 'wsl:ubuntu',
      distro: 'Ubuntu',
      remotePort: 6768,
      localPort: 0,
      label: 'Ubuntu'
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only openChannel is reached.
    { openChannel: mocks.openChannel } as never
  )
  await expect(mocks.captured.deps!.openChannel({}, {})).rejects.toMatchObject({
    code: 'WSL_DISTRO_STOPPED'
  })
  expect(mocks.openChannel).not.toHaveBeenCalled()
  const asked = mocks.readRunningState.mock.calls.at(-1)![1]
  expect(asked?.startedAfter).toBeGreaterThan(performance.now() - 1_000)
})
