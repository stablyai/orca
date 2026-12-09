import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import {
  installMappedDriveClassifierHarness,
  type RunResult,
  type WslSetup
} from './wsl-mapped-drive-classifier-test-harness'

const { readState, runProcess, seenRunning } = vi.hoisted(() => ({
  // Distros the last running list (the gate's lease) named; no wsl.exe is run to learn it.
  seenRunning: new Set<string>(['Ubuntu']),
  readState: vi.fn(async (_distro: string): Promise<'running' | 'stopped'> => 'stopped'),
  // The classifier's PowerShell: the registry and connection list, never the drive.
  runProcess: vi.fn(async (_request: { args: string[] }): Promise<RunResult> => ({
    code: 0,
    timedOut: false,
    stdout: ''
  }))
}))

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: readState,
  wasWslDistroLastSeenRunningSettled: (distro: string) => seenRunning.has(distro)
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

const { classifierSays } = installMappedDriveClassifierHarness({ readState, runProcess, wsl })

/** Launch classified the letters as Ubuntu's share, then `ms` pass. */
async function classifiedAsUbuntu(letters: string[], ms: number): Promise<void> {
  classifierSays(letters.map((letter) => `${letter}||${UBUNTU}`).join('\r\n'))
  const { classifyDriveLetters } = await import('./drive-letter-kinds')
  await classifyDriveLetters(letters)
  runProcess.mockClear()
  vi.setSystemTime(START + ms)
}

beforeEach(() => {
  wsl.distros = ['Ubuntu', 'Debian']
  seenRunning.clear()
  seenRunning.add('Ubuntu')
  // Ubuntu, the saved distro, runs; Debian, the one the drive is remapped to, is stopped.
  readState.mockImplementation(async (distro) => (distro === 'Debian' ? 'stopped' : 'running'))
})

/** 200 background reads, every gate, across L and M. */
async function storm(): Promise<void> {
  const gate = await import('./wsl-unc-access-gate')
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  for (let read = 0; read < 200; read += 1) {
    const path = `${read % 2 === 0 ? 'L' : 'M'}:\\src\\file-${read}`
    gate.wslDistroForPath(path)
    lastKnown.isWslBackedPath(path)
    await gate.blockedWslDistroForPath(path)
  }
  await new Promise((resolve) => setImmediate(resolve))
}

describe('a drive saved as a running distro share, remapped mid-session', () => {
  it('refuses and holds the stopped distro it now maps to, without booting it', async () => {
    await classifiedAsUbuntu(['L'], MINUTE)
    // Outside Orca: `net use L: \\wsl.localhost\Debian`, then Debian is stopped again.
    classifierSays(`L||${DEBIAN}`)
    const gate = await import('./wsl-unc-access-gate')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    const { isWslDistroStoppedHeld } = await import('./wsl-stopped-distro-hold')
    // The first gated read past the minute re-reads the letter before answering.
    const read = vi.fn(async () => 'read')
    await expect(gate.guardWslUncPathAccess('L:\\src\\app', read)).rejects.toMatchObject({
      code: 'WSL_DISTRO_STOPPED',
      distro: 'Debian'
    })
    expect(read).not.toHaveBeenCalled()
    expect(runProcess).toHaveBeenCalledTimes(1)
    expect(lastKnown.wslMappedDriveDistroForPath('L:\\src')).toBe('Debian')
    expect(isWslDistroStoppedHeld('Debian')).toBe(true)
    expect(gate.wslDistroForPath('L:\\src\\app')).toBe('Debian')
  })

  it('stops counting as WSL-backed once rechecked after a remap to a local folder', async () => {
    // Debian (in the catalog) is stopped, so the letter is rechecked; with every distro running it
    // waits for a relaunch or a user act, as a remap there boots nothing.
    await classifiedAsUbuntu(['L'], MINUTE)
    // Outside Orca: `net use L: /delete`, then `subst L: C:\work`.
    classifierSays('L|Fixed|')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(true)
    await vi.waitFor(() => expect(lastKnown.isWslBackedPath('L:\\repo')).toBe(false))
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('waits a minute after a classification before rechecking', async () => {
    await classifiedAsUbuntu(['L'], MINUTE - 1)
    classifierSays(`L||${DEBIAN}`)
    const gate = await import('./wsl-unc-access-gate')
    await gate.guardWslUncPathAccess('L:\\src\\app', async () => undefined)
    await new Promise((resolve) => setImmediate(resolve))
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('never runs the classifier under a read storm while every distro runs', async () => {
    seenRunning.add('Debian')
    await classifiedAsUbuntu(['L', 'M'], 4 * MINUTE)
    await storm()
    // Past the five minutes other letters wait, too: a remap to a running distro boots nothing.
    vi.setSystemTime(START + 5 * MINUTE + 1)
    await storm()
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('runs the classifier at most once a minute per letter under a read storm', async () => {
    await classifiedAsUbuntu(['L', 'M'], MINUTE)
    classifierSays(`L||${UBUNTU}\r\nM||${UBUNTU}`)
    const runsFor = (letter: string): number =>
      runProcess.mock.calls.filter(([request]) =>
        String(request.args.at(-1)).includes(`'${letter}'`)
      ).length
    await storm()
    expect([runsFor('L'), runsFor('M')]).toEqual([1, 1])
    vi.setSystemTime(START + 2 * MINUTE - 1)
    await storm()
    expect([runsFor('L'), runsFor('M')]).toEqual([1, 1])
    vi.setSystemTime(START + 2 * MINUTE + 1)
    await storm()
    expect([runsFor('L'), runsFor('M')]).toEqual([2, 2])
  })
})
