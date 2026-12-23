// Worker threads keep their own module state, so they never see the offline bridge (slice 10).
// Each path that hands a bridge project to a worker refuses in the parent, before dispatch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

const spawnHeavyWorker = vi.hoisted(() => vi.fn())
vi.mock('../../utility-worker-host/heavy-worker-spawn', () => ({ spawnHeavyWorker }))
// Every hand-off to the disk-space worker goes through its request queue.
const dispatch = vi.hoisted(() => vi.fn(async () => ({ id: 1, ok: true, row: { scanned: true } })))
vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    dispatch = dispatch
  }
}))
const realpath = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const fs = { ...actual, realpath, access: vi.fn(async () => undefined) }
  return { ...fs, default: fs }
})
// The Windows-Git route for a linked worktree, which returns before resolveCommand's check.
vi.mock('../../git/command-runner/host-routing/wsl-linked-worktree-git-routing', async (orig) => ({
  ...(await orig<object>()),
  usesHostGitForWslLinkedWorktree: () => true
}))

// Launch wiring: the drive-letter work is out of scope here, only what it registers.
vi.mock('../filesystem/wsl-mapped-drive-check-install', () => ({
  installMainWslMappedDriveChecks: () => {}
}))
vi.mock('../filesystem/wsl-mapped-drive-answers-file', () => ({
  loadWslMappedDriveAnswers: async () => {}
}))
vi.mock('../filesystem/wsl-mapped-drive-verification', () => ({
  classifyProjectDriveLetters: async () => {}
}))

const { loadWslMappedDriveStartup } = await import('../filesystem/wsl-mapped-drive-startup')
const { resolveGitCommand } =
  await import('../../git/command-runner/host-routing/git-command-resolution')
const { measureReclaimableBytesViaWorker, scanLocalWorkspaceSpaceWorktreeViaWorker } =
  await import('../../workspaces/space-analysis/workspace-space-scan-worker-client')
const { classifyWorkspaceSpaceError } =
  await import('../../workspaces/space-analysis/workspace-space-scan-control')
const { toDetectedListingRepoSnapshot } =
  await import('../../workspaces/catalog/worker/worktree-catalog-worker-protocol')
const { preserveFolderUpgradeWorktreePathAsync, setFolderUpgradeBridgeOfflineCheck } =
  await import('../../workspaces/catalog/folder-upgrade-worktree-path')
const {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError,
  wslBridgeOfflineDistroOfPath
} = await import('./wsl-bridge-offline')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const GIT_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const repo = {
  id: 'r1',
  path: REPO,
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 1,
  kind: 'git' as const,
  folderUpgradeGitRootPath: GIT_ROOT
}
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('worker dispatch with the bridge offline', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [REPO])
    setFolderUpgradeBridgeOfflineCheck((path) => wslBridgeOfflineDistroOfPath(path) !== null)
    noteWslBridgeOffline(true)
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    setFolderUpgradeBridgeOfflineCheck(() => false)
    resetWslBridgeOfflineForTests()
  })

  it('refuses Windows Git in a bridge worktree before it spawns', () => {
    expect(() => resolveGitCommand(['status'], { cwd: `${REPO}\\wt` })).toThrow(
      WslBridgeOfflineError
    )
  })

  it('never hands a bridge project to the disk-space worker', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client reads only the path before dispatch.
    const worktree = { id: `r1::${REPO}`, path: REPO } as never
    await expect(
      scanLocalWorkspaceSpaceWorktreeViaWorker(repo, worktree, 1, null)
    ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    const signal = new AbortController().signal
    await expect(
      measureReclaimableBytesViaWorker({ path: REPO, excludePaths: [] }, 5_000, signal)
    ).resolves.toBeNull()
    expect(spawnHeavyWorker).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    // Settings > Disk space lists it as unavailable (not scanned), never as a failed scan.
    expect(classifyWorkspaceSpaceError(new WslBridgeOfflineError('Ubuntu')).status).toBe(
      'unavailable'
    )
    noteWslBridgeOffline(false)
    // Gate off: the same worktree goes to the worker as today.
    await expect(
      scanLocalWorkspaceSpaceWorktreeViaWorker(repo, worktree, 1, null)
    ).resolves.toEqual({ scanned: true })
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('tells the catalog worker, which then reads no path over 9P', async () => {
    const snapshot = toDetectedListingRepoSnapshot(repo)
    expect(snapshot.wslBridgeOffline).toBe(true)
    // The worker's own check is off (its state never learns the gate): the snapshot decides.
    setFolderUpgradeBridgeOfflineCheck(() => false)
    const rows = await preserveFolderUpgradeWorktreePathAsync(snapshot, [
      { path: GIT_ROOT, head: 'a', branch: 'main', isBare: false, isMainWorktree: true }
    ])
    expect(realpath).not.toHaveBeenCalled()
    expect(rows[0]?.path).toBe(REPO)
  })

  it("launch wiring registers main's offline check, so the catalog snapshot carries it", async () => {
    setFolderUpgradeBridgeOfflineCheck(() => false)
    setWslBridgeOfflineProjectRoots(() => [])
    const catalog = {
      getRepos: () => [repo],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({})
    }
    await (
      await loadWslMappedDriveStartup('/tmp')
    )(catalog)
    expect(wslBridgeOfflineDistroOfPath(REPO)).toBe('Ubuntu')
    expect(toDetectedListingRepoSnapshot(repo).wslBridgeOffline).toBe(true)
  })

  it('decides a pending rollout at desktop main’s store load only, before any project is covered', async () => {
    const { noteWslBridgeOfflineAtLaunch, resetWslBridgeOfflineRolloutForTests } =
      await import('./wsl-bridge-offline-rollout')
    const { noteWslMoveAutoMoveAtLaunch, resetWslMoveAutoMoveForTests } =
      await import('./wsl-move-auto-move-policy')
    const catalog = {
      getRepos: () => [repo],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({}),
      getSettings: () => ({ experimentalWslHosts: true, telemetry: { installId: 'install-a' } })
    }
    for (const mainServeMode of [undefined, true, false]) {
      noteWslMoveAutoMoveAtLaunch(100, true)
      noteWslBridgeOfflineAtLaunch({ percent: 100 })
      await (
        await loadWslMappedDriveStartup('/tmp', mainServeMode)
      )(catalog)
      // Only a desktop main that isn't serving decides it on.
      expect(wslBridgeOfflineDistroOfPath(REPO), String(mainServeMode)).toBe(
        mainServeMode === false ? 'Ubuntu' : null
      )
      resetWslBridgeOfflineRolloutForTests()
      resetWslMoveAutoMoveForTests()
      noteWslBridgeOffline(false)
    }
  })

  it('leaves every worker path as today with the gate off', async () => {
    noteWslBridgeOffline(false)
    expect(toDetectedListingRepoSnapshot(repo).wslBridgeOffline).toBe(false)
    expect(() => resolveGitCommand(['status'], { cwd: `${REPO}\\wt` })).not.toThrow(
      WslBridgeOfflineError
    )
  })
})
