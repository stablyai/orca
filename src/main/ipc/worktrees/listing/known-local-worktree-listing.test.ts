import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { gitListingDrivePathSpelling } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'
import { invalidateDetectedWorktreeScanCache } from '../../../workspaces/catalog/detected-worktree-scan-cache'
import { listKnownLocalWorktrees } from './known-local-worktree-listing'

const git = promisify(execFile)
installRealWorkerThreadChildProcesses()

// Runs real Git several times, which is slow on Windows CI.
it('answers from the last good scan only, and never as proof of what exists', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-known-local-')))
  const repoPath = gitListingDrivePathSpelling(join(scratch, 'project'))
  const linkedPath = gitListingDrivePathSpelling(join(scratch, 'linked'))
  const repo: Repo = {
    id: 'known-local',
    path: repoPath,
    displayName: 'Project',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  const remote: Repo = { ...repo, id: 'known-remote', connectionId: 'offline-host' }
  const linkedId = composeWorktreeId(repo.id, linkedPath)
  const metadata: Record<string, WorktreeMeta> = {
    [linkedId]: mergeWorktreeMetaForWrite(undefined, { displayName: 'Task' })
  }
  const fixtureStore = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo, remote],
    getRepo: (id) => [repo, remote].find((row) => row.id === id),
    getProjectHostSetups: () => [],
    getAllWorktreeMeta: () => metadata,
    setWorktreeMeta: (target, updates) => {
      const next = mergeWorktreeMetaForWrite(metadata[target.id], updates)
      metadata[target.id] = next
      return next
    },
    getSettings: () => ({ workspaceDir: join(scratch, 'orca-workspaces') })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture provides the store reads and metadata writes used by these listings.
  const store = fixtureStore as unknown as Store
  const scan = () => listDetectedWorktreesForCapturedRepo(store, repo, () => true)
  const knownPaths = () =>
    listKnownLocalWorktrees(store, [repo.id, remote.id]).map((result) => [
      result.repoId,
      result.authoritative,
      result.worktrees.map((worktree) => worktree.path)
    ])
  const lastListed = [['known-local', false, [repoPath, linkedPath]]]
  setWorktreeCatalogRouteResolver(null)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await mkdir(repoPath)
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid']
    await git('git', ['init', '-qb', 'main'], { cwd: repoPath })
    await git('git', [...identity, 'commit', '--allow-empty', '-qm', 'seed'], { cwd: repoPath })
    await git('git', ['worktree', 'add', '-qb', 'task', linkedPath], { cwd: repoPath })

    expect(knownPaths()).toEqual([])
    await scan()
    expect(knownPaths()).toEqual(lastListed)

    // Removed outside Orca: still offered, not authoritative, and its saved record survives the read.
    await git('git', ['worktree', 'remove', linkedPath], { cwd: repoPath })
    expect(knownPaths()).toEqual(lastListed)
    expect(metadata[linkedId]?.displayName).toBe('Task')

    // Orca knows the project changed, so only a scan may answer.
    invalidateDetectedWorktreeScanCache(repo.id)
    expect(knownPaths()).toEqual([])
    await scan()
    expect(knownPaths()).toEqual([['known-local', false, [repoPath]]])

    await rename(repoPath, join(scratch, 'offline'))
    invalidateDetectedWorktreeScanCache(repo.id)
    await scan()
    expect(knownPaths()).toEqual([])
  } finally {
    await removeTree(scratch)
  }
}, 30_000)
