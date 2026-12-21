import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

// The one WSL probe every gated read asks (a `wsl --list --running` behind a cache). The offline
// decision must come before it, so these tests count it.
const probe = vi.hoisted(() => vi.fn(async () => 'running' as const))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: probe
}))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed: vi.fn() }))
const isDaemonSessionProvenLive = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../../runtime/terminal/stop/terminal-update-admission', () => ({
  isDaemonSessionProvenLive
}))

const { assertWslUncPathRunning, blockedWslDistroForPath, guardWslUncPathAccess } =
  await import('../filesystem/wsl-unc-access-gate')
const { resolveCommand } =
  await import('../../git/command-runner/host-routing/wsl-command-resolution')
const { assertWorkspaceAcceptsNewPty } = await import('../../ipc/pty/host-env/spawn-cwd')
const {
  assertWslBridgePathOnline,
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  runAsWslBridgeMove,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError,
  wslBridgeOffline,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots
} = await import('./wsl-bridge-offline')
const { wslBridgeOfflineQaOverride } = await import('./wsl-bridge-offline-qa-override')
const { wslBridgeOfflineRefusal } =
  await import('../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\workspaces\\app-feature'
const CODEX_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
const catalog = {
  getRepos: () => [
    { id: 'r1', path: REPO },
    { id: 'ssh', path: '\\\\wsl.localhost\\Ubuntu\\srv\\ssh', connectionId: 'target-1' }
  ],
  getFolderWorkspaces: () => [{ folderPath: '\\\\wsl.localhost\\Debian\\notes' }],
  getAllWorktreeMeta: () => ({ [`r1::${WORKTREE}`]: {}, ['ssh::\\\\wsl.localhost\\Ubuntu\\x']: {} })
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

/** Git, gh (PR refresh) and glab all resolve their wsl.exe command here before any spawn. */
const gitIn = (cwd: string) => resolveCommand('git', ['status'], cwd)
const ghIn = (cwd: string) => resolveCommand('gh', ['pr', 'view', '--json', 'number'], cwd)

describe('the offline end state for leftover bridge projects', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(catalog))
    isDaemonSessionProvenLive.mockResolvedValue(false)
    probe.mockClear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('can only turn off mid-run: once a read is off, a later yes never brings it back', () => {
    let allowed = true
    noteWslBridgeOffline(true, () => allowed)
    expect(wslBridgeOffline()).toBe(true)
    allowed = false
    expect(wslBridgeOffline()).toBe(false)
    allowed = true
    expect(wslBridgeOffline()).toBe(false)
  })

  describe('gate off (the default)', () => {
    it('changes nothing: reads probe and run, Git and gh resolve to wsl.exe, terminals start', async () => {
      const access = vi.fn(async () => 'read')
      await expect(guardWslUncPathAccess(REPO, access)).resolves.toBe('read')
      await expect(guardWslUncPathAccess(REPO, access, { wake: true })).resolves.toBe('read')
      expect(access).toHaveBeenCalledTimes(2)
      expect(probe).toHaveBeenCalled()
      expect(gitIn(REPO).wsl?.distro).toBe('Ubuntu')
      expect(ghIn(REPO).wsl?.distro).toBe('Ubuntu')
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 's1', REPO))
      ).resolves.toBeUndefined()
    })
  })

  describe('gate on', () => {
    beforeEach(() => noteWslBridgeOffline(true))

    it('the chokepoint answers offline before any WSL probe, user act or not', async () => {
      await expect(blockedWslDistroForPath(`${REPO}\\src`)).resolves.toEqual({
        distro: 'Ubuntu',
        drive: false,
        state: 'offline'
      })
      await expect(assertWslUncPathRunning(WORKTREE)).rejects.toBeInstanceOf(WslBridgeOfflineError)
      const access = vi.fn(async () => 'read')
      await expect(guardWslUncPathAccess(REPO, access)).rejects.toBeInstanceOf(
        WslBridgeOfflineError
      )
      // A click can't lift it: the bridge is gone, not stopped.
      await expect(guardWslUncPathAccess(REPO, access, { wake: true })).rejects.toBeInstanceOf(
        WslBridgeOfflineError
      )
      expect(access).not.toHaveBeenCalled()
      expect(probe).not.toHaveBeenCalled()
    })

    it('refuses Git (commit, push, pull run here too) and gh PR reads before resolving wsl.exe', () => {
      expect(() => gitIn(REPO)).toThrow(WslBridgeOfflineError)
      expect(() => gitIn(WORKTREE)).toThrow(WslBridgeOfflineError)
      expect(() => ghIn(REPO)).toThrow(WslBridgeOfflineError)
      expect(probe).not.toHaveBeenCalled()
    })

    it('carries its own code and copy, never the "start it" offer of a stopped distro', async () => {
      const error = await guardWslUncPathAccess(REPO, async () => 'read').catch((e) => e)
      expect(error.code).toBe('WSL_BRIDGE_OFFLINE')
      expect(error.message).not.toMatch(/start it|not running/)
    })

    it('starts no terminal or agent in the project', async () => {
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 's1', REPO))
      ).rejects.toBeInstanceOf(WslBridgeOfflineError)
      // A terminal elsewhere whose cwd is inside the project is refused too.
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, undefined, 's2', WORKTREE))
      ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    })

    it('lets a session the daemon still runs reattach, so its processes are not orphaned', async () => {
      isDaemonSessionProvenLive.mockResolvedValue(true)
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 'live', REPO))
      ).resolves.toBeUndefined()
    })

    it('lets the move read the project it is moving, and only inside the move', async () => {
      await expect(runAsWslBridgeMove(async () => gitIn(REPO).wsl?.distro)).resolves.toBe('Ubuntu')
      expect(() => gitIn(REPO)).toThrow(WslBridgeOfflineError)
    })

    it('covers local projects only, never other distro paths such as an agent home', () => {
      expect(wslBridgeOfflineDistroOfPath(CODEX_HOME)).toBeNull()
      expect(() => gitIn(CODEX_HOME)).not.toThrow()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\srv\\ssh')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\home\\dev\\app2')).toBeNull()
      // A Windows drive seen through the distro is covered only as a saved project.
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Debian\\notes\\a.md')).toBe('Debian')
    })

    it('covers a Task Folder root and its members only while their owner is offline', () => {
      const TASKS = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\orca\\workspaces'
      setWslBridgeOfflineProjectRoots(() =>
        wslBridgeOfflineProjectRoots({
          getRepos: () => [
            { id: 'r1', path: REPO },
            { id: 'notes', path: 'C:\\notes' }
          ],
          getFolderWorkspaces: () => [],
          getAllWorktreeMeta: () => ({
            [`r1::${TASKS}\\multi\\app`]: { taskFolderRoot: `${TASKS}\\multi` },
            ['notes::C:\\notes::workspace:1']: { taskFolderRoot: `${TASKS}\\notes-task` }
          })
        })
      )
      expect(wslBridgeOfflineDistroOfPath(`${TASKS}\\multi`)).toBe('Ubuntu')
      expect(wslBridgeOfflineDistroOfPath(`${TASKS}\\multi\\api\\src`)).toBe('Ubuntu')
      // A drive project's Task Folder rooted in the distro stays online with its project.
      expect(wslBridgeOfflineDistroOfPath(`${TASKS}\\notes-task`)).toBeNull()
    })

    it("names a Windows-drive project's workspace inside the distro as such, not as a project to move", () => {
      const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\orca\\workspaces\\web-feature'
      setWslBridgeOfflineProjectRoots(() =>
        wslBridgeOfflineProjectRoots({
          ...catalog,
          getRepos: () => [...catalog.getRepos(), { id: 'web', path: 'C:\\src\\web' }],
          getAllWorktreeMeta: () => ({
            ...catalog.getAllWorktreeMeta(),
            [`web::${MIRRORED}`]: { taskFolderRoot: `${MIRRORED}-task` },
            [`web::${REPO}\\web-inside-app`]: {}
          })
        })
      )
      const refusalOf = (path: string) => {
        try {
          assertWslBridgePathOnline(path)
        } catch (error) {
          return wslBridgeOfflineRefusal(error)
        }
        return null
      }
      expect(refusalOf(`${MIRRORED}\\src`)).toEqual({
        distro: 'Ubuntu',
        drive: false,
        driveProject: true
      })
      expect(refusalOf(`${MIRRORED}-task\\api`)).toMatchObject({ driveProject: true })
      expect(refusalOf(WORKTREE)).toEqual({ distro: 'Ubuntu', drive: false, driveProject: false })
      // Inside a WSL project's folder too, so that project is what the user moves.
      expect(refusalOf(`${REPO}\\web-inside-app`)).toMatchObject({ driveProject: false })
    })

    it('covers a project saved as a Windows drive seen through the distro, offering its drive path', async () => {
      const DRIVE_ROW = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app'
      setWslBridgeOfflineProjectRoots(() => [DRIVE_ROW])
      await expect(blockedWslDistroForPath(`${DRIVE_ROW}\\lib`)).resolves.toEqual({
        distro: 'Ubuntu',
        drive: true,
        state: 'offline'
      })
      const error = (() => {
        try {
          gitIn(DRIVE_ROW)
        } catch (caught) {
          return caught
        }
        return null
      })()
      expect(error).toBeInstanceOf(WslBridgeOfflineError)
      expect(wslBridgeOfflineRefusal(error)).toMatchObject({ distro: 'Ubuntu', drive: true })
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, undefined, 's1', DRIVE_ROW))
      ).rejects.toBeInstanceOf(WslBridgeOfflineError)
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src')).toBeNull()
      expect(probe).not.toHaveBeenCalled()
    })

    it.each([
      ['\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app', '\\\\wsl$\\Ubuntu\\mnt\\c\\src\\app\\lib'],
      ['\\\\wsl$\\Ubuntu\\mnt\\c\\src\\app', '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app\\lib'],
      ['//WSL$/Ubuntu/mnt/c/src/app', '\\\\Wsl.LocalHost\\Ubuntu\\mnt\\c\\src\\app']
    ])('covers a project saved as %s when reached as %s', (saved, requested) => {
      setWslBridgeOfflineProjectRoots(() => [saved])
      expect(wslBridgeOfflineDistroOfPath(requested)).toBe('Ubuntu')
    })

    it('covers a bridge project saved under a drive letter mapped into the distro', async () => {
      const { lastKnownWslMappedDrives } =
        await import('../filesystem/wsl-mapped-drive-last-known-read')
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1_700_000_000_000)
      lastKnownWslMappedDrives.set('W', {
        share: '\\\\wsl.localhost\\Ubuntu\\home\\dev',
        at: 1_700_000_000_000,
        lookup: 'read'
      })
      setWslBridgeOfflineProjectRoots(() => ['W:\\mapped-app'])
      try {
        expect(wslBridgeOfflineDistroOfPath('W:\\mapped-app\\src')).toBe('Ubuntu')
        // Git/gh in a mapped-drive project: the same decision as the access gate, before spawn.
        expect(() => gitIn('W:\\mapped-app')).toThrow(WslBridgeOfflineError)
        expect(() => ghIn('W:\\mapped-app\\src')).toThrow(WslBridgeOfflineError)
        await expect(blockedWslDistroForPath('W:\\mapped-app')).resolves.toMatchObject({
          state: 'offline'
        })
        expect(wslBridgeOfflineDistroOfPath('W:\\other')).toBeNull()
        expect(probe).not.toHaveBeenCalled()
      } finally {
        lastKnownWslMappedDrives.delete('W')
        vi.useRealTimers()
      }
    })

    it('stays off away from Windows', () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      expect(wslBridgeOfflineDistroOfPath(REPO)).toBeNull()
    })
  })

  it('reads the QA override on prerelease builds only', () => {
    const env = { ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
    expect(wslBridgeOfflineQaOverride(env, '1.4.400-rc.1')).toBe(true)
    expect(wslBridgeOfflineQaOverride({ ORCA_QA_WSL_BRIDGE_OFFLINE: 'off' }, '1.4.400-rc.1')).toBe(
      false
    )
    expect(wslBridgeOfflineQaOverride(env, '1.4.400')).toBeNull()
    expect(wslBridgeOfflineQaOverride({ ORCA_QA_WSL_BRIDGE_OFFLINE: 'yes' }, '1.4.400-rc.1')).toBe(
      null
    )
  })
})
