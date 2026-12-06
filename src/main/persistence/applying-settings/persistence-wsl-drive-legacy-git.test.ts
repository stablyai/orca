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
  const router = createProjectRuntimeGitRouter(store, {
    readDotGit: (folder) =>
      folder === WSL_WORKTREE
        ? { root: folder, gitdir: '/mnt/c/code/app/.git/worktrees/wt' }
        : null,
    realpath: () => null,
    automountRoots: () => ['/mnt/']
  })
  return router(cwd)
}

function routedBackgroundAdmission(store: TestStore): Promise<void> | null {
  setLocalGitRuntimeRouter((cwd) => gitDistroFor(store, cwd))
  setBackgroundWslGitGate(async () => false)
  return admitWslGit({ cwd: REPO.path, wslDistro: 'Ubuntu', admissionTier: 'background' })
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

  it('keeps status and diff on Windows and worktree commands in WSL, as stable ran them', async () => {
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

    // With or without a WSL-made worktree, everything but worktree commands runs on Windows.
    expect(gitDistroFor(store, REPO.path)).toBeUndefined()
    expect(gitDistroFor(store, WSL_WORKTREE)).toBeUndefined()
    const [reads, worktreeCommands] = await withPlatform('win32', async () => [
      getProjectRuntimeReadGitOptions(store, REPO),
      getLocalProjectWorktreeGitOptions(store, REPO)
    ])
    expect(reads).toEqual({})
    expect(worktreeCommands).toEqual({ wslDistro: 'Ubuntu' })
    // Stable never held its background worktree reads for a stopped distro.
    expect(routedBackgroundAdmission(store)).toBeNull()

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
    await expect(routedBackgroundAdmission(second)).rejects.toThrow(/stopped/)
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

  it('records nothing for a fresh profile, even after a WSL project joins it', async () => {
    const first = await loadOnWindows()
    first.updateSettings({ localWindowsRuntimeDefault: UBUNTU })
    first.addRepo(REPO)
    await first.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = await loadOnWindows()
    expect(second.getSettings().wslDriveLegacyGitRepoIds).toEqual([])
    expect(gitDistroFor(second, REPO.path)).not.toBe(undefined)
  })
})
