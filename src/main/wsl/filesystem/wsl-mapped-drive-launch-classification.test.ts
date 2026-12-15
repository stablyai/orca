import { describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import {
  SHARE,
  installMappedDriveClassifierHarness,
  type RunResult,
  type WslSetup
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

const { classifierSays, classifierWaits } = installMappedDriveClassifierHarness({
  readState,
  runProcess,
  wsl
})

describe('launch classification', () => {
  it('never waits on C:, which the classifier never saves', async () => {
    classifierWaits('')
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    let done = false
    void classifyProjectDriveLetters(['C:\\src\\app', 'L:\\src\\app']).then(() => (done = true))
    await vi.waitFor(() => expect(done).toBe(true))
    expect(String(runProcess.mock.calls[0]?.[0].args.at(-1))).not.toContain("'C'")
  })

  it('never waits on the service queries when the registry shows no WSL', async () => {
    wsl.installation = null
    let answer: (found: 'present') => void = () => undefined
    wsl.probe = new Promise((resolve) => (answer = resolve))
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const gate = await import('./wsl-unc-access-gate')
    await classifyProjectDriveLetters(['E:\\src\\app', 'L:\\src\\app'])
    expect(runProcess).not.toHaveBeenCalled()
    // With launch's classification still held, the saved answer alone refuses the mapped project.
    await expect(gate.assertWslUncPathRunning('L:\\src\\app')).rejects.toBeInstanceOf(
      gate.WslDistroStoppedError
    )
    answer('present')
    await vi.waitFor(() =>
      expect(String(runProcess.mock.calls.at(-1)?.[0].args.at(-1))).toContain("'E'")
    )
  })

  it('waits on an unanswered project drive when the registry could not be read', async () => {
    wsl.installation = null
    wsl.registryReadable = false
    classifierSays(`K||${SHARE}`)
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const gate = await import('./wsl-unc-access-gate')
    await classifyProjectDriveLetters(['K:\\src\\app'])
    await expect(gate.assertWslUncPathRunning('K:\\src\\app')).rejects.toBeInstanceOf(
      gate.WslDistroStoppedError
    )
  })

  it('waits for a letter whose saved lookup failed', async () => {
    const finish = classifierWaits(`F||${SHARE}`)
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    let done = false
    const launch = classifyProjectDriveLetters(['F:\\src\\app']).then(() => (done = true))
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalled())
    expect(done).toBe(false)
    finish()
    await launch
    expect(lastKnown.wslMappedDriveDistroForPath('F:\\src\\app')).toBe('orca-qa-own')
  })

  it('waits for projects and folders, and classifies worktree records and tabs without waiting', async () => {
    const { wslMappedDriveLaunchPaths } = await import('./wsl-mapped-drive-startup')
    const paths = wslMappedDriveLaunchPaths({
      getRepos: () => [{ path: 'L:\\repo' }],
      getFolderWorkspaces: () => [{ folderPath: 'M:\\folder' }],
      getAllWorktreeMeta: () => ({ 'repo-1::N:\\worktree': {} }),
      getWorkspaceSession: () => ({
        tabsByWorktree: { 'repo-1::O:\\tabs': [{ startupCwd: 'P:\\cwd' }, {}] }
      })
    })
    expect(paths).toEqual({
      projects: ['L:\\repo', 'M:\\folder'],
      others: ['N:\\worktree', 'O:\\tabs', 'P:\\cwd']
    })
    classifierWaits('')
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    let done = false
    void classifyProjectDriveLetters([], ['T:\\gone']).then(() => (done = true))
    await vi.waitFor(() => expect(done).toBe(true))
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('settles a missing, optical or RAM drive, so the next launch does not wait on it', async () => {
    classifierSays('U|NoRootDirectory|\r\nV|CDRom|\r\nW|Ram|')
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    await classifyProjectDriveLetters(['U:\\old', 'V:\\disc', 'W:\\ram'])
    // What the answers file carries into the next launch: settled, not failed.
    for (const letter of ['U', 'V', 'W']) {
      expect(lastKnown.wslMappedDriveLastKnownShare(letter)).toEqual({
        share: null,
        lookup: 'read'
      })
    }
  })

  it('keeps a WSL answer through a reboot that dropped its session-only mapping', async () => {
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.seedWslMappedDriveAnswers([
      { letter: 'M', share: SHARE, at: 1, lookup: 'read' },
      { letter: 'N', share: SHARE, at: 1, lookup: 'read' }
    ])
    classifierSays('L|NoRootDirectory|\r\nM|CDRom|\r\nN|Ram|')
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const { driveLetterClassifiedAt } = await import('./drive-letter-kinds')
    // A known letter is classified without the launch waiting on it.
    await classifyProjectDriveLetters(['L:\\a', 'M:\\b', 'N:\\c'])
    await vi.waitFor(() => expect(driveLetterClassifiedAt('L')).toBeDefined())
    // Still gated: the next launch, with the drive re-mapped, must not boot the distro.
    for (const letter of ['L', 'M', 'N']) {
      expect(lastKnown.wslMappedDriveDistroForPath(`${letter}:\\src`)).toBe('orca-qa-own')
    }
  })

  it('keeps a WSL answer dated after a clock that moved back', async () => {
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    // Saved in 2100: any real clock now reads as moved back from it.
    const future = 4_102_444_800_000
    lastKnown.seedWslMappedDriveAnswers([{ letter: 'K', share: SHARE, at: future, lookup: 'read' }])
    classifierSays('K|NoRootDirectory|')
    const { classifyDriveLetters } = await import('./drive-letter-kinds')
    await classifyDriveLetters(['K'])
    expect(lastKnown.wslMappedDriveAnswers()).toContainEqual(
      expect.objectContaining({ letter: 'K', share: SHARE })
    )
  })
})
