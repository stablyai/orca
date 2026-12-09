import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

type RunResult = { code: number; timedOut: boolean; stdout: string }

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
type WslSetup = {
  installation: 'present' | 'absent' | null
  distros: string[] | null
  // The service queries' answer, when a test holds them in flight.
  probe: Promise<'present' | 'absent'> | null
  registryReadable: boolean
}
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

const platform = process.platform
const SHARE = '\\\\wsl.localhost\\orca-qa-own'

function classifierSays(stdout: string): void {
  runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout })
}

const pendingRuns: (() => void)[] = []

/** A classifier run that settles only when the test says so (or the test ends). */
function classifierWaits(stdout: string): () => void {
  let finish: () => void = () => undefined
  runProcess.mockImplementation(
    () =>
      new Promise<RunResult>((resolve) => {
        finish = () => resolve({ code: 0, timedOut: false, stdout })
        pendingRuns.push(finish)
      })
  )
  return () => finish()
}

beforeEach(async () => {
  vi.resetModules()
  readState.mockReset().mockResolvedValue('stopped')
  runProcess.mockReset()
  classifierSays(`L||${SHARE}`)
  wsl.installation = 'present'
  wsl.distros = ['Ubuntu']
  wsl.probe = null
  wsl.registryReadable = true
  Object.defineProperty(process, 'platform', { value: 'win32' })
  // As main's Windows startup does: the gate's mapped-drive checks.
  const checks = await import('./wsl-mapped-drive-check-install')
  checks.installMainWslMappedDriveChecks()
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  lastKnown.seedWslMappedDriveAnswers([
    { letter: 'L', share: SHARE, at: 1, lookup: 'read' },
    { letter: 'D', share: null, at: 1, lookup: 'read' },
    { letter: 'F', share: null, at: 1, lookup: 'failed' }
  ])
})

afterEach(() => {
  // A run left hanging would hold the classifier's one-at-a-time queue for the next test.
  pendingRuns.splice(0).forEach((finish) => finish())
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform })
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
