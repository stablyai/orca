import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

type RunningState = 'running' | 'stopped' | 'unverifiable'
type RunResult = { code: number; timedOut: boolean; stdout: string }

const { readState, runProcess } = vi.hoisted(() => ({
  readState: vi.fn(async (_distro: string): Promise<RunningState> => 'stopped'),
  // The classifier's PowerShell: the registry and device type, never the drive.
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
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const platform = process.platform
const SHARE = '\\\\wsl.localhost\\orca-qa-own'

function classifierSays(stdout: string): void {
  runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout })
}

beforeEach(async () => {
  vi.resetModules()
  readState.mockReset().mockResolvedValue('stopped')
  runProcess.mockReset()
  classifierSays(`L||${SHARE}`)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  // As main's Windows startup does: the gate's mapped-drive checks.
  const checks = await import('./wsl-mapped-drive-check-install')
  checks.installMainWslMappedDriveChecks()
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  // A launch seeds what earlier runs learned; nothing here reads the drive.
  lastKnown.seedWslMappedDriveAnswers([
    { letter: 'L', share: SHARE, at: 1, lookup: 'read' },
    { letter: 'D', share: null, at: 1, lookup: 'read' }
  ])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('a project on a drive letter mapped to a stopped distro', () => {
  it('is gated like its \\\\wsl.localhost path', async () => {
    const gate = await import('./wsl-unc-access-gate')
    expect(gate.wslDistroForPath('L:\\src\\app')).toBe('orca-qa-own')
    expect(gate.wslDistroForPath('D:\\src\\app')).toBeNull()
    expect(gate.wslDistroForPath('Q:\\src\\app')).toBeNull()
    await expect(gate.assertWslUncPathRunning('L:\\src\\app')).rejects.toBeInstanceOf(
      gate.WslDistroStoppedError
    )
    expect(readState).toHaveBeenCalledWith('orca-qa-own', expect.anything())
  })

  it('is not refused once the drive is remapped away from WSL', async () => {
    classifierSays('L||\\\\nas\\projects')
    const gate = await import('./wsl-unc-access-gate')
    expect(await gate.blockedWslDistroForPath('L:\\src\\app')).toBeNull()
    expect(gate.wslDistroForPath('L:\\src\\app')).toBeNull()
  })

  it('refuses when its runtime distro is stopped even though the mapped one runs', async () => {
    readState.mockImplementation(async (distro) => (distro === 'Ubuntu' ? 'stopped' : 'running'))
    const gate = await import('./wsl-unc-access-gate')
    expect(await gate.blockedWslDistroForPath('L:\\src\\app', 'Ubuntu')).toEqual({
      distro: 'Ubuntu',
      state: 'stopped'
    })
  })

  it("answers its share in the background without reading the drive's root", async () => {
    const { resolveWslMappedDrivePath } = await import('./wsl-mapped-drive-share')
    const realpathRoot = vi.fn(async () => SHARE)
    const deps = {
      platform: 'win32' as const,
      realpathRoot,
      isRootBlocked: async () => true,
      now: () => 2,
      timeoutMs: 1_000
    }
    expect(await resolveWslMappedDrivePath('L:\\src\\app', deps)).toBe(`${SHARE}\\src\\app`)
    expect(realpathRoot).not.toHaveBeenCalled()
    // A user's add or drop reads the drive, so a remapped drive saves its new share.
    realpathRoot.mockResolvedValue('\\\\wsl.localhost\\Debian')
    expect(await resolveWslMappedDrivePath('L:\\src\\app', deps, { userAct: true })).toBe(
      '\\\\wsl.localhost\\Debian\\src\\app'
    )
  })

  describe('after the clock moved back past a saved WSL answer', () => {
    // Saved in 2100: any real clock now reads as moved back from it.
    const FUTURE = 4_102_444_800_000
    const setup = async (realpathAnswer: string) => {
      const lastKnown = await import('./wsl-mapped-drive-last-known')
      lastKnown.seedWslMappedDriveAnswers([
        { letter: 'K', share: SHARE, at: FUTURE, lookup: 'read' }
      ])
      const realpathRoot = vi.fn(async () => realpathAnswer)
      const deps = {
        platform: 'win32' as const,
        realpathRoot,
        isRootBlocked: async () => true,
        now: () => 2,
        timeoutMs: 1_000
      }
      return { lastKnown, realpathRoot, deps }
    }

    it('never reads the drive in the background', async () => {
      const { classifyWslMappedDrive } = await import('./wsl-mapped-drive-share')
      const { realpathRoot, deps } = await setup(SHARE)
      expect(await classifyWslMappedDrive('K', deps)).toEqual({ share: SHARE })
      expect(realpathRoot).not.toHaveBeenCalled()
    })

    it('re-reads the drive on a user act', async () => {
      const { refreshWslMappedDriveForUserAct } = await import('./wsl-mapped-drive-share')
      const { lastKnown, realpathRoot, deps } = await setup('\\\\nas\\projects')
      await refreshWslMappedDriveForUserAct('K:\\src\\app', deps)
      expect(realpathRoot).toHaveBeenCalledTimes(1)
      // Remapped away from WSL: the Start no longer wakes the old distro.
      expect(lastKnown.wslMappedDriveDistroForPath('K:\\src\\app')).toBeNull()
    })
  })

  it('holds a restored Windows terminal whose cwd is on the drive, until it is remapped', async () => {
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const restore = { wslPassiveRestore: true as const, sessionId: 's1', cwd: 'L:\\src\\app' }
    await expect(holdPassiveRestoreOfStoppedWslDistro(restore, undefined)).rejects.toThrow(
      /orca-qa-own/
    )
    classifierSays('L||\\\\nas\\projects')
    vi.resetModules()
    const relaunched = await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.seedWslMappedDriveAnswers([{ letter: 'L', share: SHARE, at: 1, lookup: 'read' }])
    await expect(
      relaunched.holdPassiveRestoreOfStoppedWslDistro(restore, undefined)
    ).resolves.toBeUndefined()
  })
})

describe("restoring a project's terminal on the drive, as the window asks main", () => {
  // An "Add folder" project row: its terminals' session ids carry the project path.
  const SESSION = 'repo1::L:\\home\\qa\\repo@@pane1'
  const passive = { wslPassiveRestore: true as const, sessionId: SESSION, isNewSession: false }

  it('holds before any cwd probe, as a \\\\wsl.localhost project', async () => {
    const { resolvePtySpawnStartupTarget } =
      await import('../../ipc/pty/host-env/spawn-startup-target')
    const resolveStartupCwd = vi.fn(() => 'L:\\home\\qa\\repo')
    await expect(
      resolvePtySpawnStartupTarget({
        worktreeId: 'repo1::L:\\home\\qa\\repo',
        cwd: 'L:\\home\\qa\\repo',
        sessionId: SESSION,
        shellOverride: 'powershell.exe',
        projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
        preAdopted: false,
        getSettings: undefined,
        resolveStartupCwd,
        wslStartHold: passive
      })
    ).rejects.toThrow(/orca-qa-own/)
    expect(resolveStartupCwd).not.toHaveBeenCalled()
  })

  it('never holds a pane adopted live, which already runs', async () => {
    const { resolvePtySpawnStartupTarget } =
      await import('../../ipc/pty/host-env/spawn-startup-target')
    const target = await resolvePtySpawnStartupTarget({
      worktreeId: 'repo1::L:\\home\\qa\\repo',
      cwd: 'L:\\home\\qa\\repo',
      sessionId: SESSION,
      shellOverride: 'powershell.exe',
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
      preAdopted: true,
      getSettings: undefined,
      resolveStartupCwd: () => 'L:\\home\\qa\\repo',
      wslStartHold: passive
    })
    expect(target.cwd).toBe('L:\\home\\qa\\repo')
  })

  it('holds a restore that names no cwd, from its session id alone', async () => {
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    await expect(holdPassiveRestoreOfStoppedWslDistro(passive, undefined)).rejects.toThrow(
      /orca-qa-own/
    )
  })
})

describe('user acts and live shells on the drive', () => {
  it('re-reads a remapped drive before a Start, so the old distro is not woken', async () => {
    const { refreshWslMappedDriveForUserAct } = await import('./wsl-mapped-drive-share')
    const gate = await import('./wsl-unc-access-gate')
    await refreshWslMappedDriveForUserAct('L:\\src\\app', {
      platform: 'win32',
      realpathRoot: async () => '\\\\nas\\projects',
      isRootBlocked: async () => true,
      now: () => 2,
      timeoutMs: 1_000
    })
    expect(gate.wslDistroForPath('L:\\src\\app')).toBeNull()
  })

  it('holds only a restore, not a new start the user asked for', async () => {
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const restore = { wslPassiveRestore: true as const, sessionId: 's1', cwd: 'L:\\src\\app' }
    await expect(holdPassiveRestoreOfStoppedWslDistro(restore, undefined)).rejects.toThrow(
      /orca-qa-own/
    )
    await expect(
      holdPassiveRestoreOfStoppedWslDistro({ ...restore, isNewSession: true }, undefined)
    ).resolves.toBeUndefined()
  })

  it('holds a restore even when its shell is still live, as a \\\\wsl.localhost one', async () => {
    const { holdPassiveRestoreOfStoppedWslDistro } =
      await import('../../daemon/providers/wsl/daemon-wsl-passive-restore-hold')
    const restore = { wslPassiveRestore: true as const, sessionId: 's1', cwd: 'L:\\src\\app' }
    // Why: a liveness callback the hold might grow must not exempt a live shell from the Start gate.
    const hold: (
      opts: typeof restore,
      distro: undefined,
      isSessionLive: () => Promise<boolean>
    ) => Promise<void> = holdPassiveRestoreOfStoppedWslDistro
    await expect(hold(restore, undefined, async () => true)).rejects.toThrow(/orca-qa-own/)
  })
})

describe('classifying project drive letters at launch', () => {
  it('names a session-only network drive as this logon maps it, as WSL', async () => {
    classifierSays('D|Fixed|\r\nM|Network|')
    const security = await import('../../../shared/secure-storage/windows-security-addon')
    const { createFakeWindowsSecurity } =
      await import('../../../shared/secure-storage/windows-security-addon.test-fixture')
    security.setWindowsSecurityForTests({
      ...createFakeWindowsSecurity(),
      driveConnectionsAsync: async (letters) => (letters === 'M' ? [SHARE] : [])
    })
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    await classifyProjectDriveLetters(['D:\\src\\app', 'M:\\src\\app'])
    expect(lastKnown.wslMappedDriveDistroForPath('M:\\src\\app')).toBe('orca-qa-own')
  })

  it('fails open for a network drive it cannot name, and says so once', async () => {
    classifierSays('M|Network|')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    const gate = await import('./wsl-unc-access-gate')
    await classifyProjectDriveLetters(['M:\\src\\app'])
    expect(await gate.blockedWslDistroForPath('M:\\src\\app')).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('waits for an unknown letter, but only rechecks a known one in the background', async () => {
    const finishes: (() => void)[] = []
    runProcess.mockImplementation(
      () =>
        new Promise<RunResult>((resolve) => {
          finishes.push(() => resolve({ code: 0, timedOut: false, stdout: 'L|Fixed|\r\nM|Fixed|' }))
        })
    )
    const { classifyProjectDriveLetters } = await import('./wsl-mapped-drive-verification')
    let knownDone = false
    void classifyProjectDriveLetters(['L:\\a']).then(() => (knownDone = true))
    await vi.waitFor(() => expect(knownDone).toBe(true))
    finishes[0]?.()
    let unknownDone = false
    const unknown = classifyProjectDriveLetters(['M:\\a']).then(() => (unknownDone = true))
    await vi.waitFor(() => expect(finishes).toHaveLength(2))
    expect(unknownDone).toBe(false)
    finishes[1]?.()
    await unknown
    expect(unknownDone).toBe(true)
  })
})
