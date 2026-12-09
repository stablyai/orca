import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

type RunningState = 'running' | 'stopped' | 'unverifiable'
type RunResult = { code: number; timedOut: boolean; stdout: string }

const { readState, runProcess } = vi.hoisted(() => ({
  readState: vi.fn(async (_distro: string): Promise<RunningState> => 'running'),
  // The classifier's PowerShell: the registry and connection list, never the drive.
  runProcess: vi.fn(async (_request: { args: string[] }): Promise<RunResult> => ({
    code: 0,
    timedOut: false,
    stdout: ''
  }))
}))

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: readState
}))
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  readWslInstallation: async () => 'present',
  wslServiceRegistryReadable: () => true
}))
vi.mock('../discovery/distro-catalog', () => ({ getCachedWslDistros: () => ['Ubuntu', 'Debian'] }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const platform = process.platform
const UBUNTU = '\\\\wsl.localhost\\Ubuntu'
const DEBIAN = '\\\\wsl.localhost\\Debian'
const START = 1_800_000_000_000
const MINUTE = 60_000

function classifierSays(stdout: string): void {
  runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout })
}

/** Launch classified the letters as Ubuntu's share, then `ms` pass. */
async function classifiedAsUbuntu(letters: string[], ms: number): Promise<void> {
  classifierSays(letters.map((letter) => `${letter}||${UBUNTU}`).join('\r\n'))
  const { classifyDriveLetters } = await import('./drive-letter-kinds')
  await classifyDriveLetters(letters)
  runProcess.mockClear()
  vi.setSystemTime(START + ms)
}

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  // Ubuntu, the saved distro, runs; Debian, the one the drive is remapped to, is stopped.
  readState
    .mockReset()
    .mockImplementation(async (distro) => (distro === 'Debian' ? 'stopped' : 'running'))
  runProcess.mockReset()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const checks = await import('./wsl-mapped-drive-check-install')
  checks.installMainWslMappedDriveChecks()
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('a drive saved as a running distro share, remapped mid-session', () => {
  it('refuses and holds the stopped distro it now maps to, without booting it', async () => {
    await classifiedAsUbuntu(['L'], MINUTE)
    // Outside Orca: `net use L: \\wsl.localhost\Debian`, then Debian is stopped again.
    classifierSays(`L||${DEBIAN}`)
    const gate = await import('./wsl-unc-access-gate')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    const { isWslDistroStoppedHeld } = await import('./wsl-stopped-distro-hold')
    // A background read while Ubuntu runs is allowed on the saved answer, and rechecks the letter.
    await gate.guardWslUncPathAccess('L:\\src\\app', async () => undefined)
    await vi.waitFor(() => expect(lastKnown.wslMappedDriveDistroForPath('L:\\src')).toBe('Debian'))
    expect(runProcess).toHaveBeenCalledTimes(1)
    const read = vi.fn(async () => 'read')
    await expect(gate.guardWslUncPathAccess('L:\\src\\app', read)).rejects.toMatchObject({
      code: 'WSL_DISTRO_STOPPED',
      distro: 'Debian'
    })
    expect(read).not.toHaveBeenCalled()
    expect(isWslDistroStoppedHeld('Debian')).toBe(true)
    expect(gate.wslDistroForPath('L:\\src\\app')).toBe('Debian')
  })

  it('stops counting as WSL-backed once rechecked after a remap to a local folder', async () => {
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

  it('runs the classifier at most once a minute per letter under a read storm', async () => {
    await classifiedAsUbuntu(['L', 'M'], MINUTE)
    classifierSays(`L||${UBUNTU}\r\nM||${UBUNTU}`)
    const gate = await import('./wsl-unc-access-gate')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    const storm = async (): Promise<void> => {
      for (let read = 0; read < 200; read += 1) {
        const path = `${read % 2 === 0 ? 'L' : 'M'}:\\src\\file-${read}`
        gate.wslDistroForPath(path)
        lastKnown.isWslBackedPath(path)
        await gate.blockedWslDistroForPath(path)
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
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
