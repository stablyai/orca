import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { DaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import type * as DaemonProviderState from '../../daemon/providers/lifecycle/daemon-provider-state'
import type * as WorktreeListReader from '../../git/worktrees/catalog/worktree-list-reader'
import type * as WslGate from '../../wsl/filesystem/wsl-unc-access-gate'

const git = vi.hoisted((): { listed: number; startedDistro: boolean } => ({
  listed: 0,
  startedDistro: false
}))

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
  wslDistroForPath: (path: string) => (path.includes('stopped') ? 'Ubuntu' : null),
  blockedWslDistroForPath: async (path: string) =>
    path.includes('stopped') ? { distro: 'Ubuntu', state: 'stopped' } : null
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonProviderState>()),
  getDaemonProvider: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only lists the adapter's sessions.
    ({
      listSessions: async () => [{ sessionId: 'repo::/gone@@left', pid: 4242 }]
    }) as unknown as DaemonProvider
}))

// The census outlives a test file in the shared pool; another file's hydration must not skip this one's.
vi.mock('../../memory/local-pty-census', () => ({
  isLocalPtyCensusComplete: () => false,
  markLocalPtyCensusComplete: () => {}
}))

import { listCleanupGitWorktrees } from '../cleanup/scan/workspace-cleanup-worktree-listing'
import { hydrateLocalPtyRegistryAtBoot } from '../../memory/hydrate-local-pty-registry'
import type { Store } from '../../persistence/loading-store/store'
import { pruneCreatedWorktreeRoots } from '../authorized-roots/registered-worktree-root-probes'
import { resolveAuthorizedPath } from '../../filesystem/access/filesystem-auth'
import { authorizePastStoppedDistro } from '../../ipc/filesystem/reads/stopped-distro-unchecked-path'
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

it('keeps a created worktree whose distro is stopped, and drops one gone from disk', async () => {
  const stopped = join(root, 'stopped-worktree')
  const kept = await pruneCreatedWorktreeRoots(new Set([stopped, join(root, 'gone')]), {
    roots: new Set(),
    listingFailed: false,
    wslDistro: undefined
  })
  expect([...kept]).toEqual([stopped])
})

it('names the stopped distro for a worktree it hides, but not for a link that leads out of an allowed one', async () => {
  const project = { ...repo, id: 'stopped', path: join(root, 'stopped-project') }
  const allowed = join(root, 'workspaces')
  const hidden = join(root, 'hidden')
  const outside = join(root, 'outside')
  const link = join(allowed, 'one', 'linked')
  for (const folder of [join(allowed, 'one'), hidden, outside]) {
    mkdirSync(folder, { recursive: true })
  }
  symlinkSync(outside, link, 'junction')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path authorization reads only these store members.
  const stoppedStore = {
    ...store,
    getRepos: () => [project],
    getFolderWorkspaces: () => [{ folderPath: allowed, projectGroupId: '' }],
    getAllWorktreeMeta: () => ({
      [`stopped::${join(allowed, 'one')}`]: {},
      [`stopped::${hidden}`]: {}
    })
  } as unknown as Store
  const open = (path: string) =>
    authorizePastStoppedDistro(
      path,
      stoppedStore,
      () => resolveAuthorizedPath(path, stoppedStore),
      {
        userAct: true
      }
    )

  await expect(open(link)).rejects.toThrow('Access denied: path resolves outside')
  await expect(open(hidden)).rejects.toThrow("WSL distro 'Ubuntu' is not running")
})
