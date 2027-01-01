import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { gitListingDrivePathSpelling } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { RepoWorktreeScans } from '../../../runtime/workspaces/catalog/repo-worktree-scans'
import { RuntimeManagedWorktreeQueries } from '../../../runtime/workspaces/catalog/runtime-managed-worktree-queries'
import type { ResolvedWorktree } from '../../../runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { forgetWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  setWorktreeCatalogWorkerSpawner,
  shutdownWorktreeCatalogWorkerTransport
} from '../../../workspaces/catalog/worker/worktree-catalog-host-transport'
import { createWorktreeCatalogWorkerProcessor } from '../../../workspaces/catalog/worker/worktree-catalog-worker-entry'
import type { BuildDetectedGitWorktreesRequest } from '../../../workspaces/catalog/worker/worktree-catalog-worker-protocol'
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

function isDetectedRequest(value: unknown): value is BuildDetectedGitWorktreesRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'listing:buildDetectedGit' &&
    'reqId' in value &&
    typeof value.reqId === 'number'
  )
}

class InlineCatalogWorker extends EventEmitter implements HostedWorkerThread {
  private readonly processor = createWorktreeCatalogWorkerProcessor()
  requests = 0
  postMessage(message: unknown): void {
    if (!isDetectedRequest(message)) {
      return
    }
    this.requests += 1
    void this.processor
      .process(structuredClone(message))
      .then((response) => this.emit('message', structuredClone(response)))
  }
  ref(): void {}
  unref(): void {}
  terminate(): Promise<number> {
    return Promise.resolve(0)
  }
}

it.skipIf(process.platform === 'win32')(
  'keeps a symlinked repo main checkout visible while hiding external linked worktrees',
  async () => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-symlink-visibility-')))
    const realRepoDir = join(scratch, 'real-repo')
    const externalLinkedDir = join(scratch, 'external-linked')
    const symlinkRepoPath = join(scratch, 'symlink-repo')
    const repo: Repo = {
      id: 'symlink-visibility',
      path: symlinkRepoPath,
      displayName: 'SymlinkRepo',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git',
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false
    }
    const metadata: Record<string, WorktreeMeta> = {
      [composeWorktreeId(repo.id, externalLinkedDir)]: mergeWorktreeMetaForWrite(undefined, {
        displayName: 'External'
      })
    }
    const fixtureStore = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getProjectHostSetups: () => [],
      getAllWorktreeMeta: () => metadata,
      getWorktreeMeta: (id) => metadata[id],
      setWorktreeMeta: (target, updates) => {
        const next = mergeWorktreeMetaForWrite(metadata[target.id], updates)
        metadata[target.id] = next
        return next
      },
      getSettings: () => ({ workspaceDir: join(scratch, 'orca-workspaces') })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture provides the store reads and metadata writes used by these listings.
    const store = fixtureStore as unknown as Store
    setWorktreeCatalogRouteResolver(null)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const worker = new InlineCatalogWorker()
    setWorktreeCatalogWorkerSpawner(() => worker)
    try {
      await mkdir(realRepoDir)
      const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid']
      await git('git', ['init', '-qb', 'main'], { cwd: realRepoDir })
      await git('git', [...identity, 'commit', '--allow-empty', '-qm', 'seed'], {
        cwd: realRepoDir
      })
      await git('git', ['worktree', 'add', '-qb', 'ext', externalLinkedDir], { cwd: realRepoDir })
      await symlink(realRepoDir, symlinkRepoPath)

      const expectRows = (
        rows: readonly { path: string; selectedCheckout: boolean; visible: boolean }[] | undefined
      ) => {
        expect(rows?.find((r) => r.path === realRepoDir)).toMatchObject({
          selectedCheckout: true,
          visible: true
        })
        expect(rows?.find((r) => r.path === externalLinkedDir)).toMatchObject({
          selectedCheckout: false,
          visible: false
        })
      }

      const workerListing = await listDetectedWorktreesForCapturedRepo(store, repo, () => true)
      expect(worker.requests).toBe(1)
      expectRows(
        workerListing && 'worktrees' in workerListing ? workerListing.worktrees : undefined
      )

      setWorktreeCatalogWorkerSpawner(null)
      const fallbackListing = await listDetectedWorktreesForCapturedRepo(store, repo, () => true)
      expectRows(
        fallbackListing && 'worktrees' in fallbackListing ? fallbackListing.worktrees : undefined
      )
      expect(
        listKnownLocalWorktrees(store, [repo.id]).map((e) => e.worktrees.map((w) => w.path))
      ).toEqual([[realRepoDir]])

      let resolvedRows: ResolvedWorktree[] = []
      const scans = new RepoWorktreeScans({
        getStore: () => fixtureStore,
        requireStore: () => fixtureStore
      })
      const queries = new RuntimeManagedWorktreeQueries({
        getStore: () => fixtureStore,
        listResolved: async () => resolvedRows,
        resolveRepo: async () => repo,
        selectRepos: () => [repo],
        scanRepo: (row) => scans.list(row),
        events: () => ({ notifyWorktreesChanged: vi.fn() }),
        listKnownHostIds: () => [LOCAL_EXECUTION_HOST_ID]
      })
      const runtimeDetected = await queries.listDetected(repo)
      expectRows(runtimeDetected.worktrees)
      resolvedRows = runtimeDetected.worktrees.map((row) => ({
        ...row,
        parentWorktreeId: null,
        childWorktreeIds: [],
        lineage: null,
        git: row
      }))
      const mainWorktree = resolvedRows.find((r) => r.path === realRepoDir)!
      const externalWorktree = resolvedRows.find((r) => r.path === externalLinkedDir)!
      expect(queries.isVisible(mainWorktree)).toBe(true)
      expect(queries.isVisible(externalWorktree)).toBe(false)
      expect((await queries.list(repo.id, 50)).worktrees.map((r) => r.path)).toEqual([realRepoDir])
      invalidateDetectedWorktreeScanCache(repo.id)
      expect(queries.isVisible(mainWorktree)).toBe(true)
      expect((await queries.list(repo.id, 50)).worktrees.map((r) => r.path)).toEqual([realRepoDir])
    } finally {
      shutdownWorktreeCatalogWorkerTransport()
      setWorktreeCatalogWorkerSpawner(null)
      forgetWorktreeCatalogForRepo(repo.id)
      vi.restoreAllMocks()
      await removeTree(scratch)
    }
  },
  30_000
)
