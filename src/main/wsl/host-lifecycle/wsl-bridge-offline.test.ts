import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// No distro probe in these tests: a background read of a running distro passes the E9 gate.
const blockedWslDistroForPath = vi.fn(async () => null)
vi.mock('../filesystem/wsl-path-blocked-distro', () => ({
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS: 1000
}))
const isDaemonSessionProvenLive = vi.fn(async () => false)
vi.mock('../../runtime/terminal/stop/terminal-update-admission', () => ({
  isDaemonSessionProvenLive
}))

const { guardWslUncPathAccess, WslBridgeOfflineError, WslDistroStoppedError } =
  await import('../filesystem/wsl-unc-access-gate')
const { assertWorkspaceAcceptsNewPty } = await import('../../ipc/pty/host-env/spawn-cwd')
const {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots,
  wslBridgeOfflineQaOverride
} = await import('./wsl-bridge-offline')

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

describe('the offline end state for leftover bridge projects', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(catalog))
    isDaemonSessionProvenLive.mockResolvedValue(false)
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  describe('gate off (the default)', () => {
    it('changes nothing: reads, user acts and terminals reach the bridge project as today', async () => {
      const access = vi.fn(async () => 'read')
      await expect(guardWslUncPathAccess(REPO, access)).resolves.toBe('read')
      await expect(guardWslUncPathAccess(REPO, access, { wake: true })).resolves.toBe('read')
      expect(access).toHaveBeenCalledTimes(2)
      expect(wslBridgeOfflineDistroOfPath(REPO)).toBeNull()
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 's1', REPO))
      ).resolves.toBeUndefined()
    })
  })

  describe('gate on', () => {
    beforeEach(() => {
      noteWslBridgeOffline(true)
      blockedWslDistroForPath.mockClear()
    })

    it('refuses Git and file reads, background or a user act, without running them', async () => {
      const access = vi.fn(async () => 'read')
      for (const path of [REPO, `${REPO}\\src\\index.ts`, WORKTREE]) {
        await expect(guardWslUncPathAccess(path, access)).rejects.toBeInstanceOf(
          WslBridgeOfflineError
        )
        // A click can't lift it: the bridge is gone, not stopped.
        await expect(guardWslUncPathAccess(path, access, { wake: true })).rejects.toBeInstanceOf(
          WslBridgeOfflineError
        )
      }
      expect(access).not.toHaveBeenCalled()
      // Never asks WSL whether the distro runs (E9: offline probes nothing).
      expect(blockedWslDistroForPath).not.toHaveBeenCalled()
    })

    it('is a stopped-distro refusal to existing handlers, so they keep rows and never retry into it', async () => {
      const error = await guardWslUncPathAccess(REPO, async () => 'read').catch((e) => e)
      expect(error).toBeInstanceOf(WslDistroStoppedError)
      expect(error.message).toContain('offline')
      expect(error.distro).toBe('Ubuntu')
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

    it('covers local projects only, never other distro paths such as an agent home', () => {
      expect(wslBridgeOfflineDistroOfPath(CODEX_HOME)).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\srv\\ssh')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\home\\dev\\app2')).toBeNull()
      // A Windows drive seen through the distro is a C:\ project's, not the bridge's.
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Debian\\notes\\a.md')).toBe('Debian')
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
