import { describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import {
  SHARE,
  installMappedDriveClassifierHarness,
  type RunResult,
  type WslSetup,
  logonMaps
} from './wsl-mapped-drive-classifier-test-harness'

const { readState, runProcess } = vi.hoisted(() => ({
  readState: vi.fn(async (_distro: string): Promise<'running' | 'stopped'> => 'stopped'),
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

const { classifierSays } = installMappedDriveClassifierHarness({
  readState,
  runProcess,
  wsl
})

describe('mid-session rechecks', () => {
  it('rechecks a drive saved as outside WSL, so a remap into WSL is gated', async () => {
    classifierSays(`D||${SHARE}`)
    const gate = await import('./wsl-unc-access-gate')
    expect(gate.wslDistroForPath('D:\\src\\app')).toBeNull()
    await vi.waitFor(() => expect(gate.wslDistroForPath('D:\\src\\app')).toBe('orca-qa-own'))
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('asks the WSL services before a recheck classifies, so a host without WSL never does', async () => {
    wsl.installation = null
    wsl.probe = Promise.resolve('absent')
    classifierSays(`E||${SHARE}`)
    const gate = await import('./wsl-unc-access-gate')
    gate.wslDistroForPath('D:\\src\\app')
    await wsl.probe
    // Once WSL is known, a later recheck runs: only for the letter it was asked about.
    wsl.installation = 'present'
    gate.wslDistroForPath('E:\\src\\app')
    await vi.waitFor(() => expect(gate.wslDistroForPath('E:\\src\\app')).toBe('orca-qa-own'))
    expect(runProcess.mock.calls.map(([request]) => String(request.args.at(-1)))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("'D'")])
    )
  })

  it("gets its rechecks from main's Windows startup, not from an import", async () => {
    vi.resetModules()
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.seedWslMappedDriveAnswers([{ letter: 'D', share: null, at: 1, lookup: 'read' }])
    classifierSays(`D||${SHARE}`)
    await logonMaps({})
    const startup = await import('./wsl-mapped-drive-startup')
    await startup.loadWslMappedDriveStartup('/nonexistent/orca-user-data')
    const gate = await import('./wsl-unc-access-gate')
    expect(gate.wslDistroForPath('D:\\src\\app')).toBeNull()
    await vi.waitFor(() => expect(gate.wslDistroForPath('D:\\src\\app')).toBe('orca-qa-own'))
  })

  it('holds a restored shell against the distro a drive was remapped into', async () => {
    classifierSays('L||\\\\wsl.localhost\\Debian')
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const restore = { wslPassiveRestore: true as const, sessionId: 's1', cwd: 'L:\\src\\app' }
    await expect(holdPassiveRestoreOfStoppedWslDistro(restore, undefined)).rejects.toThrow(/Debian/)
  })

  it('runs one recheck per letter at a time, and one classifier run for every letter due', async () => {
    const { recheckWslMappedDriveInBackground } = await import('./wsl-mapped-drive-verification')
    const reverify = vi.fn((_letters: readonly string[]) => new Promise<void>(() => undefined))
    for (const path of ['D:\\a', 'D:\\b', 'E:\\a', 'G:\\a', 'E:\\b']) {
      recheckWslMappedDriveInBackground(path, 0, reverify)
    }
    await Promise.resolve()
    expect(reverify.mock.calls).toEqual([[['D', 'E', 'G']]])
    const gate = await import('./wsl-unc-access-gate')
    classifierSays('H|Fixed|\r\nI|Fixed|')
    gate.wslDistroForPath('H:\\src')
    gate.wslDistroForPath('I:\\src')
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(1))
    expect(String(runProcess.mock.calls[0]?.[0].args.at(-1))).toContain("@('H','I')")
  })

  it('never classifies on a machine without WSL or without distros', async () => {
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const gate = await import('./wsl-unc-access-gate')
    for (const setup of [() => (wsl.installation = 'absent'), () => (wsl.distros = [])]) {
      wsl.installation = 'present'
      wsl.distros = ['Ubuntu']
      setup()
      await classifyProjectDriveLetters(['Q:\\repo'])
      gate.wslDistroForPath('R:\\src')
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('re-verifies a refused WSL drive at most once every five minutes', async () => {
    // The drive is gone (a dropped session mapping), so its kept WSL answer is what throttles.
    classifierSays('L|NoRootDirectory|')
    const gate = await import('./wsl-unc-access-gate')
    for (let refusal = 0; refusal < 3; refusal += 1) {
      await expect(gate.assertWslUncPathRunning('L:\\src\\app')).rejects.toBeInstanceOf(
        gate.WslDistroStoppedError
      )
    }
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('rechecks a letter at most once every five minutes', async () => {
    const gate = await import('./wsl-unc-access-gate')
    const { recheckWslMappedDriveInBackground } = await import('./wsl-mapped-drive-verification')
    const { driveLetterClassifiedAt } = await import('./drive-letter-kinds')
    classifierSays('D|Fixed|')
    gate.wslDistroForPath('D:\\src\\app')
    await vi.waitFor(() => expect(driveLetterClassifiedAt('D')).toBeDefined())
    const at = driveLetterClassifiedAt('D') ?? 0
    const reverify = vi.fn(async () => undefined)
    recheckWslMappedDriveInBackground('D:\\src\\app', at + 5 * 60_000 - 1, reverify)
    await Promise.resolve()
    expect(reverify).not.toHaveBeenCalled()
    recheckWslMappedDriveInBackground('D:\\src\\app', at + 5 * 60_000, reverify)
    await Promise.resolve()
    expect(reverify).toHaveBeenCalledTimes(1)
    expect(runProcess).toHaveBeenCalledTimes(1)
  })
})
