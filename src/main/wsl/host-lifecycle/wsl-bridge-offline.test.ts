import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

// The one WSL probe every gated read asks (a `wsl --list --running` behind a cache). The offline
// decision must come before it, so these tests count it.
const probe = vi.hoisted(() => vi.fn(async (): Promise<'running' | 'stopped'> => 'running'))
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
const { assertWorkspaceAcceptsNewPty } = await import('../../pty/host-env/spawn-cwd')
const {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  runAsWslBridgeMove,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError,
  wslBridgeOffline,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots
} = await import('./wsl-bridge-offline')

const { onWslBridgeBackOnline } = await import('./wsl-bridge-back-online')
const { runAsWslUserAct } = await import('../discovery/wsl-user-act-scope')
const { loadWslMappedDriveStartup } = await import('../filesystem/wsl-mapped-drive-startup')
const { loadNoWslMoves, MOVED_REPO, MOVED_REPO_PATH, seedRecordedWslMove } =
  await import('../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\workspaces\\app-feature'
const CODEX_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
const catalog = {
  getRepos: () => [
    { id: 'r1', path: REPO },
    { id: 'ssh', path: '\\\\wsl.localhost\\Ubuntu\\srv\\ssh', connectionId: 'target-1' }
  ],
  getFolderWorkspaces: () => [{ folderPath: '\\\\wsl.localhost\\Debian\\notes' }],
  getAllWorktreeMeta: () => ({ [`r1::${WORKTREE}`]: {}, 'ssh::\\\\wsl.localhost\\Ubuntu\\x': {} })
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

/** Git, gh (PR refresh) and glab all resolve their wsl.exe command here before any spawn. */
const gitIn = (cwd: string) => resolveCommand('git', ['status'], cwd)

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

  it('retries what it refused without the user act that noticed offline had ended', async () => {
    let allowed = true
    noteWslBridgeOffline(true, () => allowed)
    probe.mockResolvedValue('stopped')
    const retry = Promise.withResolvers<unknown>()
    const stopListening = onWslBridgeBackOnline(() =>
      retry.resolve(blockedWslDistroForPath(WORKTREE))
    )
    allowed = false
    await runAsWslUserAct('Ubuntu', async () => {
      wslBridgeOffline()
      expect(await retry.promise).toMatchObject({ distro: 'Ubuntu' })
    })
    stopListening()
    probe.mockResolvedValue('running')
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

    it('leaves a moved project to its old chats but starts no terminal there, and covers it again once the move is undone', async () => {
      const move = await seedRecordedWslMove()
      const clock = vi.spyOn(performance, 'now')
      try {
        await (
          await loadWslMappedDriveStartup(move.userDataPath)
        )({
          getRepos: () =>
            [MOVED_REPO, { id: 'r1', path: REPO, displayName: 'app' }].map((repo) => ({
              id: repo.id,
              path: repo.path,
              displayName: repo.displayName,
              badgeColor: 'gray',
              addedAt: 0
            })),
          getFolderWorkspaces: () => [],
          getAllWorktreeMeta: () => ({}),
          getWorkspaceSession: () => ({})
        })
        // Chats of the moved project stay here: their checkpoints run Git in its old folder.
        expect(() => gitIn(MOVED_REPO_PATH)).not.toThrow()
        expect(() => gitIn(REPO)).toThrow(WslBridgeOfflineError)
        // Any other tab with a start folder there, also one reopened at launch.
        for (const passiveRestore of [false, true]) {
          await expect(
            assertWorkspaceAcceptsNewPty(
              undefined,
              undefined,
              'saved-tab',
              `${MOVED_REPO_PATH}\\src`,
              passiveRestore
            )
          ).rejects.toBeInstanceOf(WslBridgeOfflineError)
        }

        loadNoWslMoves()()
        clock.mockReturnValue(performance.now() + 60_000)
        expect(() => gitIn(MOVED_REPO_PATH)).toThrow(WslBridgeOfflineError)
      } finally {
        clock.mockRestore()
        move.cleanup()
      }
    })

    it('lets a session the daemon still runs reattach, so its processes are not orphaned', async () => {
      isDaemonSessionProvenLive.mockResolvedValue(true)
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 'live', REPO))
      ).resolves.toBe('live-session')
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
  })
})
