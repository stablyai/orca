import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { run, running, registryId, oldTerminal } = vi.hoisted(() => ({
  run: vi.fn(),
  running: vi.fn(),
  registryId: vi.fn(),
  oldTerminal: vi.fn()
}))
vi.mock('../../wsl/execution/wsl-runner', () => ({ runWslProcess: run }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunning: running,
  readWslDistroRunningState: async () => ((await running()) ? 'running' : 'stopped'),
  wasWslDistroWokenSince: () => false
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistryId: registryId
}))
vi.mock('../../codex/configuration/homes/codex-pane-account-registry', () => ({
  hasRecordedLegacyWslCodexPane: oldTerminal,
  warmCodexPaneAccounts: async () => {}
}))

const LEFT = { code: 0, stdout: 'ORCA_LEGACY_SIGN_IN_LEFT\n', stderr: '', timedOut: false }
const FREE = { code: 0, stdout: 'ORCA_NO_LEGACY_SIGN_IN\n', stderr: '', timedOut: false }
const INSPECT_STARTED = 'ORCA_DRAIN_INSPECT_STARTED\n'
const SIGN_IN_FOUND = `${INSPECT_STARTED}${btoa('{"tokens":{}}')}\nmissing\n\n`
const INSTALLED = [
  { id: 'guid-ubuntu', distro: 'Ubuntu', version: 2 as const },
  { id: 'guid-docker', distro: 'docker-desktop', version: 2 as const }
]
let userData = ''

/** A new launch: nothing in memory, only the file is kept. */
async function launch(): Promise<{
  connect: (connected?: boolean) => Promise<void>
  unproven: () => Promise<number | undefined>
  left: () => Promise<number | null | undefined>
  drain: () => Promise<void>
}> {
  vi.resetModules()
  const wiring = await import('./wsl-legacy-auth-look-wiring')
  const { startLegacyWslRuntimeAuthDrain } =
    await import('../../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain')
  const free =
    await import('../../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-free-distros')
  return {
    connect: async (connected = true) => {
      vi.useFakeTimers()
      wiring.lookForLegacyWslAuthLater('Ubuntu', async () => connected)
      vi.advanceTimersByTime(30_000)
      vi.useRealTimers()
      await vi.dynamicImportSettled()
      await new Promise((resolve) => setImmediate(resolve))
    },
    unproven: async () => (await free.countDistrosWithUnprovenLegacyAuth(INSTALLED))?.unproven,
    left: async () => (await free.countDistrosWithUnprovenLegacyAuth(INSTALLED))?.left,
    drain: () =>
      startLegacyWslRuntimeAuthDrain({
        distro: 'Ubuntu',
        guestHomeLinuxPath: '/home/me',
        legacyPanePresent: false,
        resolveDestination: () => null
      })
  }
}

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-auth-free-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', userData)
  run.mockReset().mockResolvedValue(FREE)
  running.mockReset().mockResolvedValue(true)
  registryId.mockReset().mockResolvedValue('guid-ubuntu')
  oldTerminal.mockReset().mockReturnValue(false)
})
afterEach(() => {
  chmodSync(userData, 0o700)
  vi.unstubAllEnvs()
  rmSync(userData, { recursive: true, force: true })
})

it.each([
  ['meets a sign-in', { ...FREE, stdout: SIGN_IN_FOUND }, 'guid-ubuntu', 1],
  ['meets a sign-in in a distro it can not identify', { ...FREE, stdout: SIGN_IN_FOUND }, null, 0],
  [
    'can not read the retired home',
    { ...FREE, code: 46, stdout: INSPECT_STARTED },
    'guid-ubuntu',
    0
  ]
])(
  'keeps a proof across launches, until a drain %s',
  async (_name, inspection, idAtDrain, left) => {
    const first = await launch()
    expect(await first.unproven()).toBe(1)
    await first.connect()
    await vi.waitFor(async () => expect(await first.unproven()).toBe(0))

    const second = await launch()
    run.mockResolvedValue({ ...FREE, code: 4294967295, stdout: 'Wsl/Service/E_UNEXPECTED' })
    await second.drain()
    expect(registryId).toHaveBeenCalledTimes(1)
    expect(await second.unproven()).toBe(0)
    run.mockResolvedValue(inspection)
    registryId.mockResolvedValue(idAtDrain)
    await second.drain()
    await vi.waitFor(async () => expect(await second.unproven()).toBe(1))
    expect(await second.left()).toBe(left)

    run.mockResolvedValue(FREE)
    registryId.mockResolvedValue('guid-ubuntu')
    await second.connect()
    await vi.waitFor(async () => expect(await second.unproven()).toBe(0))
    run.mockResolvedValue(inspection)
    registryId.mockResolvedValue(idAtDrain)
    await second.drain()
    await vi.waitFor(async () => expect(await second.unproven()).toBe(1))
  }
)

it.each([
  ['the look finds something', () => run.mockResolvedValue(LEFT), 1],
  ['the look failed', () => run.mockResolvedValue({ ...FREE, code: 1, stdout: '' }), 0],
  ['the look was cut off', () => run.mockResolvedValue({ ...FREE, timedOut: true }), 0],
  ['wsl.exe could not run', () => run.mockRejectedValue(new Error('spawn')), 0],
  ['an old Codex terminal is recorded', () => oldTerminal.mockReturnValue(true), 1],
  [
    'the terminals are unreadable',
    () =>
      oldTerminal.mockImplementation(() => {
        throw new Error('unreadable')
      }),
    0
  ]
])('drops an earlier proof when %s', async (_name, fail, left) => {
  run.mockResolvedValue(LEFT)
  const earliest = await launch()
  await earliest.connect()
  await vi.waitFor(async () => expect(await earliest.left()).toBe(1))
  run.mockResolvedValue(FREE)
  const first = await launch()
  await first.connect()
  await vi.waitFor(async () => expect(await first.unproven()).toBe(0))
  fail()
  const second = await launch()
  await second.connect()
  await vi.waitFor(async () => expect(await second.unproven()).toBe(1))
  expect(await second.left()).toBe(left)
})

it('looks once per launch, and never into a stopped distro or one whose host left', async () => {
  const orca = await launch()
  await orca.connect(false)
  running.mockResolvedValue(false)
  await orca.connect()
  await vi.waitFor(() => expect(running).toHaveBeenCalled())
  expect(run).not.toHaveBeenCalled()

  running.mockResolvedValue(true)
  await orca.connect()
  await vi.waitFor(async () => expect(await orca.unproven()).toBe(0))
  await orca.connect()
  await vi.waitFor(() => expect(running).toHaveBeenCalledTimes(3))
  expect(run).toHaveBeenCalledTimes(1)
})

it('saves no proof from a look during which a drain met a sign-in', async () => {
  const orca = await launch()
  run.mockResolvedValue({ ...FREE, stdout: SIGN_IN_FOUND })
  await orca.drain()
  await vi.waitFor(async () => expect(await orca.left()).toBe(1))

  let endLook = (_result: typeof FREE): void => {}
  run.mockReturnValueOnce(new Promise((resolve) => (endLook = resolve)))
  await orca.connect()
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  await orca.drain()
  endLook(FREE)
  await new Promise((resolve) => setImmediate(resolve))
  expect(await orca.left()).toBe(1)
  expect(await (await launch()).left()).toBe(1)
})

const proofFile = (): string => join(userData, 'wsl-codex-auth-free-distros.json')
/** A folder in its place can be neither read nor removed as a file, on every platform. */
const lockProof = (): void => {
  renameSync(proofFile(), `${proofFile()}.aside`)
  mkdirSync(proofFile())
}
const unlockProof = (): void => {
  rmdirSync(proofFile())
  renameSync(`${proofFile()}.aside`, proofFile())
}
async function launchAfterAProof(): ReturnType<typeof launch> {
  const first = await launch()
  await first.connect()
  await vi.waitFor(async () => expect(await first.unproven()).toBe(0))
  return launch()
}

it.each([
  ['guid-ubuntu', 'count'],
  [null, 'count'],
  ['guid-ubuntu', 'drain']
] as const)('keeps a drop it could not save (%s), until the next %s', async (id, next) => {
  const orca = await launchAfterAProof()
  lockProof()
  run.mockResolvedValue({ ...FREE, stdout: SIGN_IN_FOUND })
  registryId.mockResolvedValue(id)
  await orca.drain()
  await vi.waitFor(() => expect(registryId).toHaveBeenCalledTimes(2))
  await new Promise((resolve) => setImmediate(resolve))
  expect(await orca.left()).toBeNull()
  unlockProof()
  if (next === 'count') {
    expect(await orca.unproven()).toBe(1)
  } else {
    await orca.drain()
  }
  await vi.waitFor(async () => expect(await (await launch()).unproven()).toBe(1))
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'drops a proof it can not read or write over, but adds nothing there',
  async () => {
    const orca = await launchAfterAProof()
    chmodSync(proofFile(), 0)
    registryId.mockResolvedValue('guid-other')
    await orca.connect()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setImmediate(resolve))
    expect(await orca.left()).toBeNull()
    chmodSync(proofFile(), 0o600)
    expect(await orca.unproven()).toBe(0)

    chmodSync(proofFile(), 0)
    registryId.mockResolvedValue('guid-ubuntu')
    run.mockResolvedValue({ ...FREE, stdout: SIGN_IN_FOUND })
    await orca.drain()
    await vi.waitFor(async () => expect(await orca.left()).toBe(1))

    run.mockResolvedValue(FREE)
    const next = await launchAfterAProof()
    chmodSync(userData, 0o500)
    run.mockResolvedValue({ ...FREE, stdout: SIGN_IN_FOUND })
    await next.drain()
    await vi.waitFor(async () => expect(await next.unproven()).toBe(1))
    chmodSync(userData, 0o700)
    expect(await next.unproven()).toBe(1)
    expect(await (await launch()).unproven()).toBe(1)
  }
)
