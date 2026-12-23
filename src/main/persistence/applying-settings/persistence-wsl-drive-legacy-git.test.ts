import {
  closeTestStores,
  createStore,
  makeProject,
  makeRepo,
  readPersistedState,
  testState,
  withPlatform,
  writeDataFile
} from '../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type * as NewDefaultModule from '../../wsl/filesystem/wsl-drive-project-new-default'
import { wslHostsOptedIn } from '../../wsl/host-lifecycle/wsl-host-gate'
import { createProjectRuntimeGitRouter } from '../../workspaces/execution-host/project-runtime-git-router'
import {
  getLocalProjectWorktreeGitOptions,
  getProjectRuntimeReadGitOptions
} from '../../workspaces/execution-host/project-runtime-git-options'
import {
  admitWslGit,
  setBackgroundWslGitGate,
  setLocalGitRuntimeRouter
} from '../../git/command-runner/host-routing/local-git-runtime-route'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

// The test host can't read a `C:\` checkout; the new-project pin sees one with no worktrees.
vi.mock('../../wsl/filesystem/wsl-drive-project-new-default', async (importOriginal) => {
  const actual = await importOriginal<typeof NewDefaultModule>()
  return {
    ...actual,
    applyNewWindowsDriveProjectDefault: (
      ...[readState, repo, onLaterPin]: Parameters<typeof actual.applyNewWindowsDriveProjectDefault>
    ) =>
      actual.applyNewWindowsDriveProjectDefault(readState, repo, onLaterPin, {
        platform: process.platform,
        readWorktreeLinks: () => [],
        driveLocality: () => 'windows',
        // The test host ships no server files; this stands in for a build that does.
        wslHostsTakeNewWork: () => wslHostsOptedIn(readState().settings)
      })
  }
})

type TestStore = ReturnType<typeof createStore>

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const REPO = makeRepo({ id: 'drive', path: 'C:\\code\\app' })
// A worktree stable's WSL Git made: its `.git` file links through `/mnt/c`.
const WSL_WORKTREE = 'C:\\code\\app-wt'

// Every saved profile predates the fresh-profile keys, as a stable profile does.
function writeStableProfile(settings: Record<string, unknown>, repos: Repo[], projects: Project[]) {
  const defaults = getDefaultPersistedState(testState.dir)
  const {
    experimentalWslHostsDefaultedOn: _rolloutGuard,
    experimentalWslHosts: _setting,
    wslDriveLegacyGitRepoIds: _legacy,
    ...rest
  } = defaults.settings
  writeDataFile({
    ...defaults,
    settings: { ...rest, localWindowsRuntimeDefault: UBUNTU, ...settings },
    repos,
    projects
  })
}

const loadOnWindows = (): Promise<TestStore> => withPlatform('win32', async () => createStore())

function gitDistroFor(store: TestStore, cwd: string): string | undefined {
  return testRouter(store)(cwd)
}

function testRouter(store: TestStore) {
  return createProjectRuntimeGitRouter(store, {
    readDotGit: (folder) =>
      folder === WSL_WORKTREE
        ? { root: folder, gitdir: '/mnt/c/code/app/.git/worktrees/wt' }
        : null,
    realpath: () => null,
    automountRoots: () => ['/mnt/']
  })
}

// Background Git naming the distro, with that distro stopped.
function backgroundAdmission(store: TestStore, cwd = REPO.path): Promise<void> | null {
  setLocalGitRuntimeRouter(testRouter(store))
  setBackgroundWslGitGate(async () => false)
  return admitWslGit({ cwd, wslDistro: 'Ubuntu', admissionTier: 'background' })
}

describe('pre-rollout WSL-drive projects keep their Git split', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-wsl-drive-legacy-'))
  })

  afterEach(async () => {
    setLocalGitRuntimeRouter(null)
    setBackgroundWslGitGate(null)
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("keeps stable's split: runtime-option Git in WSL, option-less Git and base-ref reads on Windows", async () => {
    const uncRepo = makeRepo({ id: 'unc', path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' })
    const projects = [
      makeProject({ id: 'p', sourceRepoIds: ['drive', 'unc'] }),
      makeProject({ id: 'p-unc', sourceRepoIds: ['unc'] }),
      makeProject({ id: 'p-folder', sourceRepoIds: ['folder'] })
    ]
    const folder = makeRepo({ id: 'folder', path: 'C:\\notes', kind: 'folder' })
    writeStableProfile({ experimentalWslHosts: false }, [REPO, uncRepo, folder], projects)
    const store = await loadOnWindows()
    expect(store.getSettings().wslDriveLegacyGitRepoIds).toEqual(['drive'])

    // With or without a WSL-made worktree, Git that names no distro runs on Windows, as on stable.
    expect(gitDistroFor(store, REPO.path)).toBeUndefined()
    expect(gitDistroFor(store, WSL_WORKTREE)).toBeUndefined()
    const [reads, runtimeOptionGit] = await withPlatform('win32', async () => [
      getProjectRuntimeReadGitOptions(store, REPO),
      getLocalProjectWorktreeGitOptions(store, REPO)
    ])
    expect(reads).toEqual({})
    // Status, diff, worktree commands and other runtime-option callers name the distro, as on stable.
    expect(runtimeOptionGit).toEqual({ wslDistro: 'Ubuntu' })
    // The router-era background wait never applied to these repos on stable.
    expect(backgroundAdmission(store)).toBeNull()

    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().settings.wslDriveLegacyGitRepoIds).toEqual(['drive'])
  })

  it('routes to WSL Git once the user picks it, and keeps that across restarts', async () => {
    writeStableProfile(
      { experimentalWslHosts: true, experimentalWslHostsDefaultedOn: true },
      [REPO],
      [makeProject({ id: 'p', sourceRepoIds: ['drive'] })]
    )
    const first = await loadOnWindows()
    first.updateSettings({ wslDriveLegacyGitRepoIds: [] })
    await first.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = await loadOnWindows()
    expect(second.getSettings().wslDriveLegacyGitRepoIds).toEqual([])
    expect(gitDistroFor(second, REPO.path)).toBe('Ubuntu')
    expect(gitDistroFor(second, WSL_WORKTREE)).toBe('Ubuntu')
    await expect(backgroundAdmission(second)).rejects.toThrow(/stopped/)
    // A folder the router can't place still never boots the distro.
    await expect(backgroundAdmission(second, 'C:\\elsewhere')).rejects.toThrow(/stopped/)
  })

  it('leaves a profile that turned WSL hosts on by hand before the rollout on WSL Git', async () => {
    writeStableProfile(
      { experimentalWslHosts: true },
      [REPO],
      [makeProject({ id: 'p', sourceRepoIds: ['drive'] })]
    )
    const store = await loadOnWindows()
    expect(store.getSettings().wslDriveLegacyGitRepoIds).toEqual([])
    expect(gitDistroFor(store, REPO.path)).toBe('Ubuntu')
  })

  it('records nothing for a fresh profile; a repo added on a WSL default runs on Windows', async () => {
    const pinned = makeRepo({ id: 'pinned', path: 'C:\\code\\pinned' })
    const first = await loadOnWindows()
    const broadcasts: unknown[] = []
    first.onSettingsChanged((updates) => broadcasts.push(updates))
    // Added on the host default, then the default moved: unpinned, yet never pre-rollout.
    await withPlatform('win32', async () => first.addRepo(REPO))
    first.updateSettings({ localWindowsRuntimeDefault: UBUNTU })
    await withPlatform('win32', async () => first.addRepo(pinned))
    // Main reports the pin itself, so a clone, create, CLI or mobile add reaches the desktop too.
    expect(broadcasts).toContainEqual({ wslRuntimeRetiredNoticeRepoIds: ['pinned'] })
    await first.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = await loadOnWindows()
    expect(second.getSettings().wslDriveLegacyGitRepoIds).toEqual([])
    const pinnedProject = second
      .getProjects()
      .find((project) => project.sourceRepoIds.includes('pinned'))
    expect(pinnedProject?.localWindowsRuntimePreference).toEqual({ kind: 'windows-host' })
    expect(gitDistroFor(second, pinned.path)).toBeUndefined()
    expect(gitDistroFor(second, REPO.path)).toBe('Ubuntu')
    expect(second.getSettings().wslRuntimeRetiredNoticeRepoIds).toEqual(['pinned'])
  })

  it('drops a queued notice when its repo is removed', async () => {
    const store = await loadOnWindows()
    store.updateSettings({ localWindowsRuntimeDefault: UBUNTU })
    await withPlatform('win32', async () => store.addRepo(REPO))
    expect(store.getSettings().wslRuntimeRetiredNoticeRepoIds).toEqual([REPO.id])
    store.removeProjectForHost({ id: REPO.id, executionHostId: 'local' })
    expect(store.getSettings().wslRuntimeRetiredNoticeRepoIds).toEqual([])
  })

  it('with WSL hosts off, a repo added on a WSL default keeps inheriting it and queues nothing', async () => {
    const first = await loadOnWindows()
    first.updateSettings({ localWindowsRuntimeDefault: UBUNTU, experimentalWslHosts: false })
    await withPlatform('win32', async () => first.addRepo(REPO))
    const project = first.getProjects().find((entry) => entry.sourceRepoIds.includes(REPO.id))
    expect(project?.localWindowsRuntimePreference).toBeUndefined()
    expect(first.getSettings().wslRuntimeRetiredNoticeRepoIds ?? []).toEqual([])
  })
})
