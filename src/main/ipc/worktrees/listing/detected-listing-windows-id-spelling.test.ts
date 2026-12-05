import { expect, it, vi } from 'vitest'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'

const scanned = vi.hoisted((): { rows: GitWorktreeInfo[] } => ({ rows: [] }))
vi.mock('./detected-worktree-scan-cache', () => ({
  listDetectedGitWorktrees: async () => ({
    superseded: false,
    gitWorktrees: scanned.rows,
    fresh: false,
    generation: 1
  }),
  applyFreshDetectedWorktreeScanSideEffects: async () => true
}))
vi.mock('../../../workspaces/catalog/local-worktree-scan-generation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLocalWorktreeScanGenerationCurrent: () => true
}))
vi.mock('./worktree-host-ownership', () => ({
  findExactRepoOwner: (store: Store, repoId: string) => store.getRepo(repoId),
  hasConflictingStoredWorktreeOwner: () => false,
  isCapturedRepoCurrent: () => true
}))
// The listed ids are what this test checks; classification is covered elsewhere.
vi.mock('./hosted-detected-git-worktrees', () => ({
  buildDetectedGitWorktreesAsync: async (_store: Store, repo: Repo, rows: GitWorktreeInfo[]) =>
    rows.map((row) => ({ id: composeWorktreeId(repo.id, row.path), path: row.path }))
}))

import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'

const windowsPath = 'C:/Users/runneradmin/orca-e2e-repo'
const wslPath = 'C:\\Users\\runneradmin\\orca-e2e-repo'
const repo: Repo = {
  id: 'repo-1',
  path: 'C:\\Users\\RUNNER~1\\orca-e2e-repo',
  displayName: 'Project',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

// After a switch to the WSL runtime, WSL git lists the checkout as C:\…; its id must not move (#57087 bisect).
it('lists a WSL-spelled checkout under the id its Windows-git metadata uses', async () => {
  const storedId = composeWorktreeId(repo.id, windowsPath)
  const metadata = { [storedId]: { displayName: 'Task' } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only these store members with the scan and builders mocked.
  const store = {
    getRepos: () => [repo],
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => metadata,
    getAllWorktreeMetaForHost: () => metadata,
    getWorkspaceMetadataCursor: () => undefined
  } as unknown as Store
  scanned.rows = [
    { path: wslPath, head: 'abc', branch: 'refs/heads/main', isBare: false, isMainWorktree: true }
  ]
  const result = await listDetectedWorktreesForCapturedRepo(store, repo, () => true)
  expect(result && 'worktrees' in result ? result.worktrees.map((w) => w.id) : result).toEqual([
    storedId
  ])
})
