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
import { pinExistingWslDriveProjectsToWindowsGit } from '../../wsl/filesystem/wsl-drive-project-upgrade-pin'

// The test host has no `C:\` checkouts to read, so each repo's worktree links come from the map;
// a missing entry reads as unreadable.
const worktreeLinks = new Map<string, string[] | 'stalls'>()

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const PINNED = { kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' } as const

function writeProfile(settings: Record<string, unknown>, repos: Repo[], projects: Project[]): void {
  const defaults = getDefaultPersistedState(testState.dir)
  const {
    experimentalWslHostsDefaultedOn: _rolloutGuard,
    experimentalWslHosts: _setting,
    wslDriveProjectsPinnedToWindowsGit: _pinGuard,
    ...rest
  } = defaults.settings
  writeDataFile({
    ...defaults,
    settings: { ...rest, localWindowsRuntimeDefault: UBUNTU, ...settings },
    repos,
    projects
  })
}

const driveRepo = makeRepo({ id: 'drive', path: 'C:\\code\\app' })
const driveProject = makeProject({ id: 'p-drive', sourceRepoIds: ['drive'] })

// Load, then the startup pass that runs before the Git router installs.
async function loadOnWindows() {
  const store = await withPlatform('win32', async () => createStore())
  await pinExistingWslDriveProjectsToWindowsGit(store, {
    platform: 'win32',
    readWorktreeLinks: async (repoPath) => {
      const links = worktreeLinks.get(repoPath)
      return links === 'stalls' ? new Promise(() => {}) : (links ?? null)
    },
    budgetMs: 20
  })
  return store
}

function gitDistroFor(store: Awaited<ReturnType<typeof createStore>>, cwd: string) {
  const router = createProjectRuntimeGitRouter(store, {
    readDotGit: () => null,
    realpath: () => null,
    automountRoots: () => ['/mnt/']
  })
  return router(cwd)
}

// Loading re-keys a one-repo project to its repo, so look it up by repo.
function project(store: Awaited<ReturnType<typeof createStore>>, repoId: string) {
  return store.getProjects().find((entry) => entry.sourceRepoIds.includes(repoId))
}

function preference(store: Awaited<ReturnType<typeof createStore>>, repoId: string) {
  return project(store, repoId)?.localWindowsRuntimePreference
}

describe('WSL-drive projects keep Windows Git when WSL hosts default on', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-wsl-drive-pin-'))
    worktreeLinks.clear()
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('pins an existing Windows-drive project on a WSL default, so its Git stays on Windows', async () => {
    writeProfile({ experimentalWslHosts: false }, [driveRepo], [driveProject])
    const store = await loadOnWindows()
    expect(preference(store, 'drive')).toEqual(PINNED)
    expect(gitDistroFor(store, 'C:\\code\\app')).toBeUndefined()
    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().settings.wslDriveProjectsPinnedToWindowsGit).toBe(true)
    expect(readPersistedState().projects?.[0]?.localWindowsRuntimePreference).toEqual(PINNED)
  })

  it('pins a per-project WSL override too', async () => {
    writeProfile(
      {},
      [driveRepo],
      [{ ...driveProject, localWindowsRuntimePreference: { kind: 'wsl', distro: 'Debian' } }]
    )
    const store = await loadOnWindows()
    expect(preference(store, 'drive')).toEqual({ ...PINNED, distro: 'Debian' })
  })

  it('leaves a profile that turned WSL hosts on by hand before the rollout on WSL Git', async () => {
    writeProfile({ experimentalWslHosts: true }, [driveRepo], [driveProject])
    const store = await loadOnWindows()
    expect(preference(store, 'drive')).toBeUndefined()
    expect(gitDistroFor(store, 'C:\\code\\app')).toBe('Ubuntu')
    expect(store.getSettings().wslDriveProjectsPinnedToWindowsGit).toBe(true)
  })

  it('pins once on a profile that already ran the rollout, and keeps a later switch to WSL Git', async () => {
    writeProfile(
      { experimentalWslHosts: true, experimentalWslHostsDefaultedOn: true },
      [driveRepo],
      [driveProject]
    )
    const first = await loadOnWindows()
    expect(preference(first, 'drive')).toEqual(PINNED)
    first.updateProject(project(first, 'drive')!.id, { localWindowsRuntimePreference: UBUNTU })
    await first.flushPendingOrThrowAsync()
    await closeTestStores()

    const second = await loadOnWindows()
    expect(preference(second, 'drive')).toEqual(UBUNTU)
    expect(gitDistroFor(second, 'C:\\code\\app')).toBe('Ubuntu')
  })

  it('leaves folder, UNC, Windows-host, pinned and WSL-linked projects alone', async () => {
    const repos = [
      makeRepo({ id: 'folder', path: 'C:\\notes', kind: 'folder' }),
      makeRepo({ id: 'unc', path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' }),
      makeRepo({ id: 'host', path: 'C:\\host' }),
      makeRepo({ id: 'pinned', path: 'C:\\pinned' }),
      makeRepo({ id: 'linked', path: 'C:\\linked' })
    ]
    worktreeLinks.set('C:\\linked', ['/mnt/c/linked/.git/worktrees/feature'])
    const projects = [
      makeProject({ id: 'p-folder', sourceRepoIds: ['folder'] }),
      makeProject({ id: 'p-unc', sourceRepoIds: ['unc'] }),
      makeProject({
        id: 'p-host',
        sourceRepoIds: ['host'],
        localWindowsRuntimePreference: { kind: 'windows-host' }
      }),
      makeProject({
        id: 'p-pinned',
        sourceRepoIds: ['pinned'],
        localWindowsRuntimePreference: { ...PINNED, distro: 'Debian' }
      }),
      makeProject({ id: 'p-linked', sourceRepoIds: ['linked'] })
    ]
    writeProfile({}, repos, projects)
    const store = await loadOnWindows()
    for (const saved of projects) {
      expect(preference(store, saved.sourceRepoIds[0])).toEqual(saved.localWindowsRuntimePreference)
    }
  })

  it('pins when links are unreadable or stall, even with WSL hosts turned off', async () => {
    const repos = [
      makeRepo({ id: 'readable', path: 'C:\\readable' }),
      makeRepo({ id: 'stalled', path: 'Z:\\stalled' })
    ]
    worktreeLinks.set('C:\\readable', ['C:/readable/.git/worktrees/feature'])
    worktreeLinks.set('Z:\\stalled', 'stalls')
    writeProfile(
      { experimentalWslHosts: false, experimentalWslHostsDefaultedOn: true },
      [driveRepo, ...repos],
      [
        driveProject,
        makeProject({ id: 'p-readable', sourceRepoIds: ['readable'] }),
        makeProject({ id: 'p-stalled', sourceRepoIds: ['stalled'] })
      ]
    )
    const store = await loadOnWindows()
    for (const repoId of ['drive', 'readable', 'stalled']) {
      expect(preference(store, repoId)).toEqual(PINNED)
    }
  })

  it('changes no project off Windows and settles the guard at load', async () => {
    writeProfile({}, [driveRepo], [driveProject])
    const store = await withPlatform('darwin', async () => createStore())
    await pinExistingWslDriveProjectsToWindowsGit(store)
    expect(preference(store, 'drive')).toBeUndefined()
    expect(store.getSettings().wslDriveProjectsPinnedToWindowsGit).toBe(true)
  })
})
