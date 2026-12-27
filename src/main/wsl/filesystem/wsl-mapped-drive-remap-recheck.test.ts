import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type * as RunningCache from '../discovery/wsl-running-distro-cache'
import {
  installMappedDriveClassifierHarness,
  type RunResult,
  type WslSetup
} from './wsl-mapped-drive-classifier-test-harness'

const { readState, runProcess, seenRunning, persistent, listing, registryReads } = vi.hoisted(
  () => ({
    // Distros the last running list (the gate's lease) named; no wsl.exe is run to learn it.
    seenRunning: new Set<string>(),
    // Whether a running list was probed recently; stale when false.
    listing: { fresh: true, ageMs: 0 },
    // HKCU\Network\<letter>\RemotePath: what a persistent mapping (`net use /persistent:yes`) saves.
    persistent: new Map<string, string>(),
    registryReads: { count: 0 },
    readState: vi.fn(async (_distro: string): Promise<'running' | 'stopped'> => 'stopped'),
    // The classifier's PowerShell: the registry and device type, never the drive.
    runProcess: vi.fn(async (_request: { args: string[] }): Promise<RunResult> => ({
      code: 0,
      timedOut: false,
      stdout: ''
    }))
  })
)

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: readState,
  wasWslDistroLastSeenRunningSettled: (distro: string) => seenRunning.has(distro)
}))
vi.mock('../discovery/wsl-running-distro-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof RunningCache>()),
  peekConfirmedRunningWslDistrosObservation: () =>
    listing.fresh
      ? { distros: [...seenRunning], probeStartedAt: performance.now() - listing.ageMs }
      : null
}))
vi.mock('../../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: (root: number, path: string) => {
      registryReads.count += 1
      const remote = root === 1 ? persistent.get(path.replace(/^Network\\/, '')) : undefined
      return remote === undefined
        ? null
        : { RemotePath: { name: 'RemotePath', type: 1, value: remote } }
    }
  })
}))
vi.mock('@orca/process-host', () => ({ runProcess }))
const wsl = vi.hoisted((): WslSetup => ({
  installation: 'present',
  distros: ['Ubuntu'],
  probe: null,
  registryReadable: true
}))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: () => wsl.installation,
  readWslInstallation: () => wsl.probe ?? Promise.resolve(wsl.installation),
  wslServiceRegistryReadable: () => wsl.registryReadable
}))
vi.mock('../discovery/distro-catalog', () => ({ getCachedWslDistros: () => wsl.distros }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const UBUNTU = '\\\\wsl.localhost\\Ubuntu'
const DEBIAN = '\\\\wsl.localhost\\Debian'
const START = 1_800_000_000_000
const MINUTE = 60_000

// Before the harness loads the classifier, which keeps `Date.now` as its clock.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
})

const { classifierSays, classifierWaits } = installMappedDriveClassifierHarness({
  readState,
  runProcess,
  wsl
})

afterEach(() => vi.unstubAllEnvs())

beforeEach(() => {
  wsl.distros = ['Ubuntu', 'Debian']
  persistent.clear()
  registryReads.count = 0
  listing.fresh = true
  listing.ageMs = 0
  seenRunning.clear()
  seenRunning.add('Ubuntu')
  // Ubuntu, the saved distro, runs; Debian, the one a drive is remapped to, is stopped.
  readState.mockImplementation(async (distro) => (distro === 'Debian' ? 'stopped' : 'running'))
})

/** Launch classified the letters as Ubuntu's share; then the classifier is counted afresh. */
async function classifiedAsUbuntu(letters: string[], options: { persistent?: boolean } = {}) {
  classifierSays(letters.map((letter) => `${letter}||${UBUNTU}`).join('\r\n'))
  for (const letter of options.persistent ? letters : []) {
    persistent.set(letter, UBUNTU)
  }
  const { classifyDriveLetters } = await import('./drive-letter-kinds')
  await classifyDriveLetters(letters)
  runProcess.mockClear()
}

/** Background reads of each letter through every gate, every 15 seconds for `minutes`. */
async function readStorm(minutes: number, letters: string[], from = START): Promise<void> {
  const gate = await import('./wsl-unc-access-gate')
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  for (let at = from; at <= from + minutes * MINUTE; at += 15_000) {
    vi.setSystemTime(at)
    for (const path of letters.map((letter) => `${letter}:\\src\\a`)) {
      lastKnown.isWslBackedPath(path)
      gate.wslDistroForPath(path)
      await gate.blockedWslDistroForPath(path)
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function refusedRead(path: string): Promise<{ distro: unknown; read: boolean }> {
  const gate = await import('./wsl-unc-access-gate')
  let read = false
  const error = await gate
    .guardWslUncPathAccess(path, async () => {
      read = true
    })
    .catch((caught: unknown) => caught)
  const distro = error instanceof gate.WslDistroStoppedError ? error.distro : undefined
  return { distro, read }
}

describe('a drive saved as a running distro share', () => {
  it.each([
    ['L', 'C:'],
    ['C', 'D:']
  ])(
    'refuses the first read after a persistent remap of %s: to a stopped distro, from the registry, with Windows on %s',
    async (letter, systemDrive) => {
      vi.stubEnv('SystemDrive', systemDrive)
      // Debian ran when the drive was remapped to it (the remap boots it), then stopped unannounced.
      seenRunning.add('Debian')
      await classifiedAsUbuntu([letter], { persistent: true })
      await readStorm(2, [letter])
      expect(runProcess).not.toHaveBeenCalled()
      // Outside Orca: `net use L: /delete`, `net use L: \\wsl.localhost\Debian /persistent:yes`.
      persistent.set(letter, DEBIAN)
      classifierSays(`${letter}||${DEBIAN}`)
      // Past the second a read of the old value serves.
      vi.setSystemTime(START + 2 * MINUTE + 1_000)
      expect(await refusedRead(`${letter}:\\src\\app`)).toEqual({ distro: 'Debian', read: false })
      expect(runProcess).toHaveBeenCalledTimes(1)
    }
  )

  it('refuses a persistent remap that lands while a run is already in flight', async () => {
    await classifiedAsUbuntu(['L'], { persistent: true })
    await classifiedAsUbuntu(['M'])
    vi.setSystemTime(START + MINUTE)
    // M's timed run (Debian is stopped) is in flight, answering from before the remap.
    const finish = classifierWaits(`L||${UBUNTU}\r\nM||${UBUNTU}`)
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.isWslBackedPath('M:\\repo')
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(1))
    persistent.set('L', DEBIAN)
    // The gate reads the new registry value and joins that run before it settles.
    const read = refusedRead('L:\\src\\app')
    await new Promise((resolve) => setImmediate(resolve))
    finish()
    expect(await read).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('refuses the next read after a remap that landed during a run which already settled', async () => {
    await classifiedAsUbuntu(['L'], { persistent: true })
    await classifiedAsUbuntu(['M'])
    vi.setSystemTime(START + MINUTE)
    const finish = classifierWaits(`L||${UBUNTU}\r\nM||${UBUNTU}`)
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.isWslBackedPath('M:\\repo')
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(1))
    // Remapped while M's timed run is in flight; the run settles with L's old answer, just now.
    persistent.set('L', DEBIAN)
    finish()
    const { driveLetterClassifiedAt } = await import('./drive-letter-kinds')
    await vi.waitFor(() =>
      expect(driveLetterClassifiedAt('L')).toBeGreaterThanOrEqual(START + MINUTE)
    )
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })
})
