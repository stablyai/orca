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
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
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

it('writes nothing while reading, and sends only visible rows whose identity is already saved', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-known-read-only-')))
  testState.dir = join(scratch, 'profile')
  const at = (name: string) => gitListingDrivePathSpelling(join(scratch, name))
  const paths = { saved: at('saved'), legacy: at('legacy'), accented: at('caf\u00e9') }
  try {
    await Promise.all([mkdir(testState.dir), mkdir(paths.saved), mkdir(paths.legacy)])
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid']
    for (const cwd of [paths.saved, paths.legacy]) {
      await git('git', ['init', '-qb', 'main'], { cwd })
      await git('git', [...identity, 'commit', '--allow-empty', '-qm', 'seed'], { cwd })
    }
    await git('git', ['worktree', 'add', '-qb', 'accented', paths.accented], { cwd: paths.saved })

    const store = createStore()
    const project = (id: string, path: string, kind: 'git' | 'folder') =>
      makeRepo({ id, path, kind, externalWorktreeVisibility: 'hide' })
    const repos = [
      project('saved', paths.saved, 'git'),
      project('legacy', paths.legacy, 'git'),
      project('unsaved-folder', scratch, 'folder'),
      project('legacy-folder', scratch, 'folder')
    ]
    repos.forEach((repo) => store.addRepo(repo))
    const save = (repoId: string, path: string) =>
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: composeWorktreeId(repoId, path), hostId: 'local' }),
        { displayName: repoId, instanceId: `${repoId}-identity` }
      )
    // Rows only an older build wrote: no identity, or another spelling of the listed path.
    const legacy = (repoId: string, path: string) => {
      const { instanceId: _instanceId, ...meta } = save('saved', paths.saved)
      store.getAllWorktreeMeta()[composeWorktreeId(repoId, path)] = meta
    }
    save('saved', paths.saved)
    legacy('legacy', paths.legacy)
    legacy('legacy-folder', scratch)
    legacy('saved', paths.accented.normalize('NFD'))

    // Background readers warm the catalog without the sidebar listing's discovery writes.
    for (const repo of repos.slice(0, 2)) {
      const { runtimeKey } = resolveWorktreeScanRuntime(store, repo)
      await readDesktopWorktreeCatalog(store, repo, runtimeKey, {}, false)
    }
    const before = structuredClone(store.getAllWorktreeMeta())
    const written = vi.fn()
    store.onStateWritten(written)

    const known = listKnownLocalWorktrees(
      store,
      repos.map((repo) => repo.id)
    )
    expect(
      known.map((result) => [
        result.repoId,
        result.worktrees.map((worktree) => [worktree.path, worktree.instanceId])
      ])
    ).toEqual([['saved', [[paths.saved, 'saved-identity']]]])
    expect(listKnownLocalWorktrees(store, ['legacy'])).toEqual([])
    expect(store.getAllWorktreeMeta()).toEqual(before)
    expect(written).not.toHaveBeenCalled()
  } finally {
    await closeTestStores()
    await removeTree(scratch)
  }
})
