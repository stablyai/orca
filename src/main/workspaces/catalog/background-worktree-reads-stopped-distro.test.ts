import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { DaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import type * as DaemonProviderState from '../../daemon/providers/lifecycle/daemon-provider-state'
import type * as WorktreeListReader from '../../git/worktrees/catalog/worktree-list-reader'
import type * as RuntimeGitOptions from '../execution-host/project-runtime-git-options'
import type * as WslGate from '../../wsl/filesystem/wsl-unc-access-gate'

const git = vi.hoisted(
  (): { listed: number; startedDistro: boolean; runtimeDistroStopped: boolean } => ({
    listed: 0,
    startedDistro: false,
    runtimeDistroStopped: false
  })
)

// Git looks into every linked worktree, so a listing that doesn't ask otherwise starts their distro.
vi.mock('../../git/worktrees/catalog/worktree-list-reader', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListReader>()),
  readTranslatedWorktreeGraph: async (
    path: string,
    options: { keepDistrosStopped?: boolean } = {}
  ) => {
    git.listed += 1
    git.startedDistro ||= !options.keepDistrosStopped
    return [{ path, head: 'abc', branch: 'refs/heads/main', isBare: false, isMainWorktree: true }]
  }
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  wslDistroForPath: (path: string, wslDistro?: string) =>
    path.includes('stopped') ? 'Ubuntu' : (wslDistro ?? null),
  blockedWslDistroForPath: async (path: string, wslDistro?: string) =>
    path.includes('stopped') || wslDistro ? { distro: 'Ubuntu', state: 'stopped' } : null
}))
vi.mock('../execution-host/project-runtime-git-options', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeGitOptions>()),
  getWorktreeMirrorDistroForRuntime: () => (git.runtimeDistroStopped ? 'Ubuntu' : undefined)
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonProviderState>()),
  getDaemonProvider: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only lists the adapter's sessions.
    ({
      listSessions: async () => [{ sessionId: 'repo::/gone@@left', pid: 4242 }]
    }) as unknown as DaemonProvider
}))

import { listCleanupGitWorktrees } from '../cleanup/scan/workspace-cleanup-worktree-listing'
import { hydrateLocalPtyRegistryAtBoot } from '../../memory/hydrate-local-pty-registry'
import type { Store } from '../../persistence/loading-store/store'
import { pruneCreatedWorktreeRoots } from '../authorized-roots/registered-worktree-root-probes'
import { resolveRegisteredWorktreePath } from '../authorized-roots/registered-worktree-roots-cache'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-background-listing-')))
const repo: Repo = {
  id: 'repo',
  path: join(root, 'repo'),
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listings read only these store members.
const store = {
  getRepos: () => [repo],
  getProjects: () => [],
  getSettings: () => ({}),
  getAllWorktreeMeta: () => ({}),
  getFolderWorkspaces: () => [],
  getProjectGroups: () => []
} as unknown as Store

afterEach(() => {
  git.listed = 0
  git.startedDistro = false
  git.runtimeDistroStopped = false
  rmSync(root, { recursive: true, force: true })
})

it.each([
  ['a path is checked', () => resolveRegisteredWorktreePath(join(root, 'elsewhere'), store)],
  ['Orca starts with leftover terminals', () => hydrateLocalPtyRegistryAtBoot(store)],
  ['cleanup lists', () => listCleanupGitWorktrees(store, repo, false, undefined, 'fresh')]
])('starts no distro of a linked worktree when %s', async (_when, list) => {
  mkdirSync(repo.path, { recursive: true })
  await list().catch(() => undefined)
  expect(git.listed).toBeGreaterThan(0)
  expect(git.startedDistro).toBe(false)
})

it("opens a drive worktree of a project whose Git's distro is stopped, and none inside the distro", async () => {
  const project = { ...repo, id: 'drive', path: join(root, 'drive') }
  const inDistro = join(root, 'stopped-share', 'inside')
  const onDrive = join(root, 'on-drive')
  for (const [name, path] of [
    ['a', onDrive],
    ['b', inDistro]
  ]) {
    mkdirSync(join(project.path, '.git', 'worktrees', name), { recursive: true })
    writeFileSync(join(project.path, '.git', 'worktrees', name, 'gitdir'), `${path}/.git\n`)
  }
  git.runtimeDistroStopped = true
  const driveStore = { ...store, getRepos: () => [project] }

  await expect(resolveRegisteredWorktreePath(onDrive, driveStore)).resolves.toBe(onDrive)
  await expect(resolveRegisteredWorktreePath(inDistro, driveStore)).rejects.toThrow('Access denied')
  expect(git.listed).toBe(0)
})

it('keeps a created worktree whose distro is stopped, and drops one gone from disk', async () => {
  const stopped = join(root, 'stopped-worktree')
  const kept = await pruneCreatedWorktreeRoots(new Set([stopped, join(root, 'gone')]), {
    roots: new Set(),
    listingFailed: false,
    wslDistro: undefined
  })
  expect([...kept]).toEqual([stopped])
})
