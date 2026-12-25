import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type * as RunningCache from '../discovery/wsl-running-distro-cache'
import {
  installMappedDriveClassifierHarness,
  logonMaps,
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
  it('runs no classifier over ten minutes of reads while every distro runs', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    await classifiedAsUbuntu(['M'])
    await readStorm(10, ['L', 'M'])
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('refuses the first read after a persistent remap to a stopped distro, from the registry', async () => {
    // Debian ran when the drive was remapped to it (the remap boots it), then stopped unannounced.
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    await readStorm(2, ['L'])
    expect(runProcess).not.toHaveBeenCalled()
    // Outside Orca: `net use L: /delete`, `net use L: \\wsl.localhost\Debian /persistent:yes`.
    persistent.set('L', DEBIAN)
    classifierSays(`L||${DEBIAN}`)
    // Past the second a read of the old value serves.
    vi.setSystemTime(START + 2 * MINUTE + 1_000)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('catches a persistent mapping deleted and replaced by a local folder, with one run', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    vi.setSystemTime(START + MINUTE)
    expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(true)
    // Outside Orca: `net use L: /delete`, then `subst L: C:\work`.
    persistent.delete('L')
    classifierSays('L|Fixed|')
    vi.setSystemTime(START + MINUTE + 1_000)
    lastKnown.isWslBackedPath('L:\\repo')
    await vi.waitFor(() => expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(false))
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('refuses the first read after a persistent mapping is swapped for a session-only one', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    vi.setSystemTime(START + MINUTE)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: undefined, read: true })
    // Outside Orca: `net use L: /delete`, `net use L: \\wsl.localhost\Debian /persistent:no`.
    persistent.delete('L')
    classifierSays(`L||${DEBIAN}`)
    vi.setSystemTime(START + MINUTE + 1_000)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('runs once, not every read, when a persistent key vanishes but the drive still maps there', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    vi.setSystemTime(START + MINUTE)
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.isWslBackedPath('L:\\repo')
    // The same share, now mapped for this session only.
    persistent.delete('L')
    await readStorm(10, ['L'], START + MINUTE + 1_000)
    expect(runProcess).toHaveBeenCalledTimes(1)
    expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(true)
  })

  it('treats a running list over a minute old as unknown: the five-minute timer', async () => {
    seenRunning.add('Debian')
    listing.ageMs = MINUTE + 1
    await classifiedAsUbuntu(['L'])
    await readStorm(10, ['L'])
    expect(runProcess).toHaveBeenCalledTimes(2)
  })

  it('matches the persistent mapping in another spelling of the same share', async () => {
    classifierSays('L||\\\\wsl$\\Ubuntu\\a')
    persistent.set('L', '\\\\wsl.localhost\\ubuntu\\a\\')
    const { classifyDriveLetters } = await import('./drive-letter-kinds')
    await classifyDriveLetters(['L'])
    runProcess.mockClear()
    await readStorm(10, ['L'])
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('refuses on the registry answer when the classifier fails after a persistent remap', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    persistent.set('L', DEBIAN)
    runProcess.mockResolvedValue({ code: 1, timedOut: false, stdout: '' })
    vi.setSystemTime(START + MINUTE)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('keeps the vanished-key check armed through a failed run, until a run succeeds', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    vi.setSystemTime(START + MINUTE)
    lastKnown.isWslBackedPath('L:\\repo')
    // Outside Orca: `net use L: /delete`, then `subst L: C:\work`; PowerShell fails the first time.
    persistent.delete('L')
    runProcess.mockResolvedValue({ code: 1, timedOut: false, stdout: '' })
    vi.setSystemTime(START + MINUTE + 1_000)
    await (await import('./wsl-unc-access-gate')).blockedWslDistroForPath('L:\\repo')
    expect(runProcess).toHaveBeenCalledTimes(1)
    expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(true)
    // Past the classifier's failure backoff, the next due read retries.
    classifierSays('L|Fixed|')
    vi.setSystemTime(START + 2 * MINUTE + 2_000)
    lastKnown.isWslBackedPath('L:\\repo')
    await vi.waitFor(() => expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(false))
    expect(runProcess).toHaveBeenCalledTimes(2)
  })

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

  it('adopts the registry spelling when the classifier garbles a name, instead of rerunning', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L'], { persistent: true })
    // Remapped to a distro named outside the console code page; PowerShell's output mangles it.
    persistent.set('L', '\\\\wsl.localhost\\Ünïcode')
    classifierSays('L||\\\\wsl.localhost\\Ãœnã¯code')
    await readStorm(10, ['L'], START + MINUTE)
    expect(runProcess).toHaveBeenCalledTimes(1)
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    expect(lastKnown.wslMappedDriveDistroForPath('L:\\src')).toBe('Ünïcode')
  })

  it('reads the registry at most once a second for a sweep over many paths', async () => {
    await classifiedAsUbuntu(['L'], { persistent: true })
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    vi.setSystemTime(START + MINUTE)
    for (let path = 0; path < 1_000; path += 1) {
      lastKnown.isWslBackedPath(`L:\\worktrees\\${path}`)
    }
    expect(registryReads.count).toBe(1)
    vi.setSystemTime(START + MINUTE + 1_000)
    for (let path = 0; path < 1_000; path += 1) {
      lastKnown.isWslBackedPath(`L:\\worktrees\\${path}`)
    }
    expect(registryReads.count).toBe(2)
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('catches a session-only remap to a stopped distro after a minute, never stalling a read', async () => {
    await classifiedAsUbuntu(['L'])
    // Outside Orca: `net use L: \\wsl.localhost\Debian /persistent:no`; no registry key.
    vi.setSystemTime(START + MINUTE - 1)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: undefined, read: true })
    expect(runProcess).not.toHaveBeenCalled()
    vi.setSystemTime(START + MINUTE)
    // The timed run starts in the background: this read answers while PowerShell is still running.
    const finish = classifierWaits(`L||${DEBIAN}`)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: undefined, read: true })
    expect(runProcess).toHaveBeenCalledTimes(1)
    finish()
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    await vi.waitFor(() => expect(lastKnown.wslMappedDriveDistroForPath('L:\\src')).toBe('Debian'))
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
  })

  it('waits five minutes when no recent running list says which distros run', async () => {
    listing.fresh = false
    await classifiedAsUbuntu(['L'])
    await readStorm(10, ['L'])
    expect(runProcess).toHaveBeenCalledTimes(2)
  })

  it('stops counting as WSL-backed after a remap to a local folder, while a distro is stopped', async () => {
    await classifiedAsUbuntu(['L'])
    // Outside Orca: `net use L: /delete`, then `subst L: C:\work`.
    classifierSays('L|Fixed|')
    vi.setSystemTime(START + MINUTE)
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(true)
    await vi.waitFor(() => expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(false))
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('checks every saved WSL letter in one classifier run a minute under a read storm', async () => {
    await classifiedAsUbuntu(['L', 'M'])
    classifierSays(`L||${UBUNTU}\r\nM||${UBUNTU}`)
    await readStorm(10, ['L', 'M'])
    expect(runProcess).toHaveBeenCalledTimes(10)
    for (const [request] of runProcess.mock.calls) {
      expect(String(request.args.at(-1))).toContain("@('L','M')")
    }
  })

  it('backs off a letter whose mapping is gone', async () => {
    await classifiedAsUbuntu(['L'])
    // A dropped session mapping: no drive at L, so its WSL answer stands.
    classifierSays('L|NoRootDirectory|')
    await readStorm(30, ['L'])
    // A minute, then 2, 4, 8 and 16 apart: five runs in half an hour, not thirty.
    expect(runProcess.mock.calls.length).toBeLessThanOrEqual(5)
  })
})

describe('a saved mapping this logon overrides with a session-only one', () => {
  it('is known by the session one at launch, so a stopped distro is not read', async () => {
    persistent.set('L', UBUNTU)
    await logonMaps({ L: DEBIAN })
    await classifiedAsUbuntu(['L'])
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
  })

  it('keeps that answer over the saved one, without a classifier run per read', async () => {
    readState.mockResolvedValue('running')
    persistent.set('L', UBUNTU)
    await logonMaps({ L: DEBIAN })
    await classifiedAsUbuntu(['L'])
    classifierSays(`L||${UBUNTU}`)
    seenRunning.add('Debian')
    await readStorm(10, ['L'])
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    expect(lastKnown.wslMappedDriveDistroForPath('L:\\src')).toBe('Debian')
    expect(runProcess.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('is noticed mid-session with the saved one unchanged, and no process', async () => {
    await classifiedAsUbuntu(['L'], { persistent: true })
    // Outside Orca: `net use L: \\\\wsl.localhost\\Debian /persistent:no`.
    await logonMaps({ L: DEBIAN })
    vi.setSystemTime(START + MINUTE)
    expect(await refusedRead('L:\\src\\app')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('holds a read that overlaps the question, and asks again when it got no answer', async () => {
    await classifiedAsUbuntu(['L'], { persistent: true })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await logonMaps('no answer')
    vi.setSystemTime(START + MINUTE)
    const both = await Promise.all([refusedRead('L:\\src\\a'), refusedRead('L:\\src\\b')])
    expect(both.map(({ read }) => read)).toEqual([false, false])
    // Still held just after, though Ubuntu, the last answer, runs.
    expect((await refusedRead('L:\\src\\a')).read).toBe(false)
    const { settledDriveLetterKinds } = await import('./drive-letter-kinds')
    expect(settledDriveLetterKinds()).toEqual([])
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const restore = { wslPassiveRestore: true as const, sessionId: 's1', cwd: 'L:\\src' }
    await expect(holdPassiveRestoreOfStoppedWslDistro(restore, undefined)).rejects.toThrow()

    await logonMaps({ L: DEBIAN })
    vi.setSystemTime(START + MINUTE + 1_000)
    expect(await refusedRead('L:\\src\\a')).toEqual({ distro: 'Debian', read: false })
    expect(runProcess).not.toHaveBeenCalled()
  })
})

describe('a drive saved as a stopped distro share', () => {
  it.each([
    ['a recent running list', true],
    ['no recent running list', false]
  ])('runs no more classifiers over ten minutes than before, with %s', async (_, fresh) => {
    readState.mockResolvedValue('stopped')
    seenRunning.clear()
    listing.fresh = fresh
    await classifiedAsUbuntu(['L', 'M'])
    await readStorm(10, ['L', 'M'])
    // As before this change: each letter's refusal re-verifies once every five minutes, nothing more.
    expect(runProcess.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('never rechecks while its distro is held stopped, even with no recent running list', async () => {
    readState.mockResolvedValue('stopped')
    seenRunning.clear()
    listing.fresh = false
    await classifiedAsUbuntu(['L'])
    vi.setSystemTime(START + 5 * MINUTE)
    // A refusal just read Ubuntu stopped.
    const { holdWslDistroStopped } = await import('./wsl-stopped-distro-hold')
    holdWslDistroStopped('Ubuntu')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.isWslBackedPath('L:\\src\\a')
    await new Promise((resolve) => setImmediate(resolve))
    expect(runProcess).not.toHaveBeenCalled()
  })
})
