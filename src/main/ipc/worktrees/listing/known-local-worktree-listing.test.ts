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
import { resolveWorktreeScanRuntime } from '../../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'
import {
  invalidateDetectedWorktreeScanCache,
  readDesktopWorktreeCatalog
} from './detected-worktree-scan-cache'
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

it('writes nothing while reading, and sends only visible, already saved rows of the requested projects', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-known-read-only-')))
  const repoPath = gitListingDrivePathSpelling(join(scratch, 'project'))
  const hiddenPath = gitListingDrivePathSpelling(join(scratch, 'hidden'))
  const accentedPath = gitListingDrivePathSpelling(join(scratch, 'caf\u00e9'))
  const repo: Repo = {
    id: 'read-only',
    path: repoPath,
    displayName: 'Project',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git',
    externalWorktreeVisibility: 'hide'
  }
  const folder: Repo = { ...repo, id: 'read-only-folder', path: scratch, kind: 'folder' }
  const unrequested: Repo = { ...repo, id: 'unrequested' }
  const repos = [repo, folder, unrequested]
  // Saved under the path spelling an older build wrote; a normal listing moves it.
  const staleId = composeWorktreeId(repo.id, accentedPath.normalize('NFD'))
  const metadata: Record<string, WorktreeMeta> = {
    [staleId]: mergeWorktreeMetaForWrite(undefined, { displayName: 'Old spelling' }),
    [composeWorktreeId(repo.id, repoPath)]: mergeWorktreeMetaForWrite(undefined, {
      instanceId: 'saved'
    })
  }
  const setWorktreeMeta = vi.fn(() => mergeWorktreeMetaForWrite(undefined, {}))
  const adoptWorktreeIdentity = vi.fn(() => true)
  const fixtureStore = {
    ...partialRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => repos.find((row) => row.id === id),
      getProjectHostSetups: () => [],
      getAllWorktreeMeta: () => metadata,
      setWorktreeMeta,
      getSettings: () => ({ workspaceDir: join(scratch, 'orca-workspaces') })
    }),
    adoptWorktreeIdentity
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture provides the store reads and metadata writes used by these listings.
  const store = fixtureStore as unknown as Store
  setWorktreeCatalogRouteResolver(null)
  try {
    await mkdir(repoPath)
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid']
    await git('git', ['init', '-qb', 'main'], { cwd: repoPath })
    await git('git', [...identity, 'commit', '--allow-empty', '-qm', 'seed'], { cwd: repoPath })
    await git('git', ['worktree', 'add', '-qb', 'hidden', hiddenPath], { cwd: repoPath })
    await git('git', ['worktree', 'add', '-qb', 'accented', accentedPath], { cwd: repoPath })
    // Background readers warm the catalog without the sidebar listing's discovery writes.
    const { runtimeKey } = resolveWorktreeScanRuntime(store, repo)
    await readDesktopWorktreeCatalog(store, repo, runtimeKey, {}, false)

    const known = listKnownLocalWorktrees(store, [repo.id, folder.id])
    expect(
      known.map((result) => [result.repoId, result.worktrees.map((worktree) => worktree.path)])
    ).toEqual([[repo.id, [repoPath]]])
    expect(setWorktreeMeta).not.toHaveBeenCalled()
    expect(adoptWorktreeIdentity).not.toHaveBeenCalled()
  } finally {
    await removeTree(scratch)
  }
})
