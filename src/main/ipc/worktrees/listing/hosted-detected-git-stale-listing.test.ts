import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ProviderRequestId } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  setWorktreeCatalogWorkerSpawner,
  shutdownWorktreeCatalogWorkerTransport
} from '../../../workspaces/catalog/worker/worktree-catalog-host-transport'
import { createWorktreeCatalogWorkerProcessor } from '../../../workspaces/catalog/worker/worktree-catalog-worker-entry'
import type { BuildDetectedGitWorktreesRequest } from '../../../workspaces/catalog/worker/worktree-catalog-worker-protocol'
import { invalidateDetectedWorktreeScanCache } from './detected-worktree-scan-cache'
import { listHostQualifiedDetectedWorktrees } from './host-qualified-worktree-listing'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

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

class ControllableCatalogWorker extends EventEmitter implements HostedWorkerThread {
  posted: BuildDetectedGitWorktreesRequest[] = []
  terminated = 0
  onRequest?: (request: BuildDetectedGitWorktreesRequest) => void

  postMessage(message: unknown): void {
    if (isDetectedRequest(message)) {
      this.posted.push(message)
      this.onRequest?.(message)
    }
  }

  ref(): void {}
  unref(): void {}

  terminate(): Promise<number> {
    this.terminated += 1
    return Promise.resolve(0)
  }
}

function providerReqId(value: string): ProviderRequestId {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded ProviderRequestId test fixture.
  return value as ProviderRequestId
}

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

describe('hosted detected git listing stale-refresh and worker-death recovery', () => {
  let scratchDir = ''
  let repoPath = ''
  let repo: Repo
  let store: Store

  beforeEach(async () => {
    setWorktreeCatalogRouteResolver(null)
    scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-hosted-stale-listing-')))
    repoPath = join(scratchDir, 'repo')
    await mkdir(repoPath, { recursive: true })
    await git(['init', '-q', '-b', 'main'], repoPath)
    await git(['config', 'user.email', 'test@example.invalid'], repoPath)
    await git(['config', 'user.name', 'Test'], repoPath)
    await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
    await git(['add', '-A'], repoPath)
    await git(['commit', '-qm', 'seed'], repoPath)

    repo = {
      id: `hosted-stale-repo-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      path: repoPath,
      displayName: 'repo',
      badgeColor: '#3b82f6',
      addedAt: 0,
      kind: 'git'
    }
    const metadata: Record<string, ReturnType<typeof mergeWorktreeMetaForWrite>> = {}
    const fixtureStore = partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepoRegistrations: (id) => (id === repo.id ? [repo] : []),
      getProjectHostSetups: () => [],
      getAllWorktreeMeta: () => metadata,
      getWorktreeMeta: (id) => metadata[id],
      setWorktreeMeta: (target, updates) => {
        const next = mergeWorktreeMetaForWrite(metadata[target.id], updates)
        metadata[target.id] = next
        return next
      },
      getSettings: () => ({
        workspaceDir: join(scratchDir, 'ws'),
        nestWorkspaces: false,
        worktreeVisibilityDefaults: { external: 'show' },
        workspaceDirHistory: []
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies the store reads and metadata writes used by detected git listing.
    store = fixtureStore as unknown as Store
  })

  afterEach(async () => {
    shutdownWorktreeCatalogWorkerTransport()
    setWorktreeCatalogWorkerSpawner(null)
    setWorktreeCatalogRouteResolver(null)
    await removeTree(scratchDir)
  })

  it('reruns and includes a worktree added during the utility-host classification await', async () => {
    const addedPath = join(scratchDir, 'ws', 'added-wt')
    const addedId = composeWorktreeId(repo.id, addedPath)
    let firstRequestArrived!: () => void
    const firstRequestReady = new Promise<void>((resolve) => {
      firstRequestArrived = resolve
    })
    let releaseFirstReply!: () => void
    const firstReplyGate = new Promise<void>((resolve) => {
      releaseFirstReply = resolve
    })
    let requestCount = 0

    setWorktreeCatalogWorkerSpawner(() => {
      const worker = new ControllableCatalogWorker()
      const processor = createWorktreeCatalogWorkerProcessor()
      worker.onRequest = (request) => {
        requestCount += 1
        const currentRequest = requestCount
        void processor.process(structuredClone(request)).then(async (response) => {
          if (currentRequest === 1) {
            firstRequestArrived()
            await firstReplyGate
          }
          worker.emit('message', structuredClone(response))
        })
      }
      return worker
    })

    const initialListing = listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-initial-add'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await firstRequestReady

    // A worktree is added and the watcher invalidates while the first classification is in flight.
    await git(['worktree', 'add', '-q', '-b', 'added-wt', addedPath], repoPath)
    invalidateDetectedWorktreeScanCache(repo.id)
    const watcherRefresh = listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-watcher-add'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    releaseFirstReply()
    const [initialResult, watcherResult] = await Promise.all([initialListing, watcherRefresh])

    expect(initialResult.status).toBe('complete')
    expect(watcherResult.status).toBe('complete')
    if (initialResult.status !== 'complete' || watcherResult.status !== 'complete') {
      throw new Error('Expected complete listings')
    }
    expect(initialResult.result.worktrees.map((w) => w.id)).toContain(addedId)
    expect(watcherResult.result.worktrees.map((w) => w.id)).toContain(addedId)
  })

  it('reruns and excludes a worktree removed during the utility-host classification await', async () => {
    const doomedPath = join(scratchDir, 'ws', 'doomed-wt')
    const doomedId = composeWorktreeId(repo.id, doomedPath)
    const mainId = composeWorktreeId(repo.id, repoPath)
    await git(['worktree', 'add', '-q', '-b', 'doomed-wt', doomedPath], repoPath)

    let firstRequestArrived!: () => void
    const firstRequestReady = new Promise<void>((resolve) => {
      firstRequestArrived = resolve
    })
    let releaseFirstReply!: () => void
    const firstReplyGate = new Promise<void>((resolve) => {
      releaseFirstReply = resolve
    })
    let requestCount = 0

    setWorktreeCatalogWorkerSpawner(() => {
      const worker = new ControllableCatalogWorker()
      const processor = createWorktreeCatalogWorkerProcessor()
      worker.onRequest = (request) => {
        requestCount += 1
        const currentRequest = requestCount
        void processor.process(structuredClone(request)).then(async (response) => {
          if (currentRequest === 1) {
            firstRequestArrived()
            await firstReplyGate
          }
          worker.emit('message', structuredClone(response))
        })
      }
      return worker
    })

    const initialListing = listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-initial-remove'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await firstRequestReady

    await git(['worktree', 'remove', '--force', doomedPath], repoPath)
    invalidateDetectedWorktreeScanCache(repo.id)
    const watcherRefresh = listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-watcher-remove'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    releaseFirstReply()
    const [initialResult, watcherResult] = await Promise.all([initialListing, watcherRefresh])

    expect(initialResult.status).toBe('complete')
    expect(watcherResult.status).toBe('complete')
    if (initialResult.status !== 'complete' || watcherResult.status !== 'complete') {
      throw new Error('Expected complete listings')
    }
    expect(initialResult.result.worktrees.map((w) => w.id)).toEqual([mainId])
    expect(watcherResult.result.worktrees.map((w) => w.id)).toEqual([mainId])
    expect(initialResult.result.worktrees.map((w) => w.id)).not.toContain(doomedId)
    expect(watcherResult.result.worktrees.map((w) => w.id)).not.toContain(doomedId)
  })

  it('recovers when the utility-host helper exits mid-listing and spawns a fresh helper next', async () => {
    const mainId = composeWorktreeId(repo.id, repoPath)
    let spawns = 0

    setWorktreeCatalogWorkerSpawner(() => {
      spawns += 1
      const spawnNumber = spawns
      const worker = new ControllableCatalogWorker()
      const processor = createWorktreeCatalogWorkerProcessor()
      worker.onRequest = (request) => {
        if (spawnNumber === 1) {
          queueMicrotask(() => worker.emit('exit', 1))
          return
        }
        void processor.process(structuredClone(request)).then((response) => {
          worker.emit('message', structuredClone(response))
        })
      }
      return worker
    })

    const crashedListing = await listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-crash-1'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(crashedListing.status).toBe('complete')
    if (crashedListing.status !== 'complete') {
      throw new Error('Expected in-process fallback recovery')
    }
    expect(crashedListing.result.worktrees.map((w) => w.id)).toEqual([mainId])
    expect(spawns).toBe(1)

    invalidateDetectedWorktreeScanCache(repo.id)
    const recoveredListing = await listHostQualifiedDetectedWorktrees(store, {
      providerRequestId: providerReqId('req-crash-2'),
      repoId: repo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(recoveredListing.status).toBe('complete')
    if (recoveredListing.status !== 'complete') {
      throw new Error('Expected respawned helper recovery')
    }
    expect(recoveredListing.result.worktrees.map((w) => w.id)).toEqual([mainId])
    expect(spawns).toBe(2)
  })
})
