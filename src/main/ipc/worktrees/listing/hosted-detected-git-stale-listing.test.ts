import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ProviderRequestId } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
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
import { buildDetectedGitWorktreesAsync } from './hosted-detected-git-worktrees'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'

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

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trimEnd()
}

// Why: listed ids use Git's spelling of a checkout (C:/… under Git for Windows), not node:path's.
async function gitListedWorktreeId(repoId: string, checkoutPath: string): Promise<string> {
  return composeWorktreeId(repoId, await git(['rev-parse', '--show-toplevel'], checkoutPath))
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
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepoRegistrations: (id) => (id === repo.id ? [repo] : []),
      getProjectHostSetups: () => [],
      getAllWorkspaceSessionPartitionIds: () => [],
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
    const addedId = await gitListedWorktreeId(repo.id, addedPath)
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
    await git(['worktree', 'add', '-q', '-b', 'doomed-wt', doomedPath], repoPath)
    const doomedId = await gitListedWorktreeId(repo.id, doomedPath)
    const mainId = await gitListedWorktreeId(repo.id, repoPath)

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
    const mainId = await gitListedWorktreeId(repo.id, repoPath)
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

  it('reacquires updated repo visibility and import policy on rerun instead of publishing stale visibility under the new generation', async () => {
    const externalPath = join(scratchDir, 'external-wt')
    await git(['worktree', 'add', '-q', '-b', 'external-wt', externalPath], repoPath)
    const externalId = await gitListedWorktreeId(repo.id, externalPath)

    let currentRepo: Repo = {
      ...repo,
      externalWorktreeVisibility: 'hide',
      importedExternalWorktreePaths: []
    }
    const metadata: Record<string, ReturnType<typeof mergeWorktreeMetaForWrite>> = {}
    const policyStore = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [currentRepo],
      getRepo: (id) => (id === currentRepo.id ? currentRepo : undefined),
      getRepoRegistrations: (id) => (id === currentRepo.id ? [currentRepo] : []),
      getProjectHostSetups: () => [],
      getAllWorkspaceSessionPartitionIds: () => [],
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
        worktreeVisibilityDefaults: { external: 'hide' },
        workspaceDirHistory: []
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies store methods used by detected git listing.
    const liveStore = policyStore as unknown as Store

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

    const listingPromise = listHostQualifiedDetectedWorktrees(liveStore, {
      providerRequestId: providerReqId('req-policy-rerun'),
      repoId: currentRepo.id,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await firstRequestReady

    // User imports the external worktree while the old listing is awaiting classification.
    currentRepo = {
      ...currentRepo,
      importedExternalWorktreePaths: [externalPath]
    }
    invalidateDetectedWorktreeScanCache(currentRepo.id)
    releaseFirstReply()

    const result = await listingPromise
    expect(result.status).toBe('complete')
    if (result.status !== 'complete') {
      throw new Error('Expected complete listing after policy rerun')
    }
    const externalRow = result.result.worktrees.find((w) => w.id === externalId)
    expect(externalRow?.visible).toBe(true)
  })

  it('avoids fallback on unrelated comment/pin or setting writes when duplicates collapse (N and 10N), while falling back when duplicate existence, strong-Orca flags, or listing settings change', async () => {
    const runCase = async (
      worktreeCount: number,
      mutation:
        | 'unrelated-comment-and-theme'
        | 'duplicate-existence'
        | 'strong-orca'
        | 'workspace-dir'
    ) => {
      let releaseReply!: () => void
      const replyGate = new Promise<void>((resolve) => {
        releaseReply = resolve
      })
      let workerStarted!: () => void
      const started = new Promise<void>((resolve) => {
        workerStarted = resolve
      })
      setWorktreeCatalogWorkerSpawner(() => {
        const next = new ControllableCatalogWorker()
        const processor = createWorktreeCatalogWorkerProcessor()
        next.onRequest = (request) => {
          void processor.process(structuredClone(request)).then(async (response) => {
            workerStarted()
            await replyGate
            next.emit('message', structuredClone(response))
          })
        }
        return next
      })

      const stateListeners = new Set<(domains?: readonly string[]) => void>()
      const baseSettings = {
        worktreeVisibilityDefaults: { external: 'show' as const },
        workspaceDir: '/tmp/wt',
        nestWorkspaces: false,
        workspaceDirHistory: []
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies all settings fields read by detected git listing.
      let liveSettings = baseSettings as unknown as GlobalSettings
      const testRepo: Repo = {
        id: 'repo-narrow',
        path: '/tmp/repo-narrow',
        displayName: 'repo-narrow',
        badgeColor: '#3b82f6',
        addedAt: 0,
        kind: 'git'
      }
      const rows: GitWorktreeInfo[] = [
        {
          path: '/tmp/repo-narrow',
          head: 'head-main',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        },
        {
          path: '/tmp/repo-narrow/dup',
          head: 'head-dup',
          branch: 'refs/heads/dup',
          isBare: false,
          isMainWorktree: false
        },
        {
          path: '/tmp/repo-narrow/dup/',
          head: 'head-dup',
          branch: 'refs/heads/dup',
          isBare: false,
          isMainWorktree: false
        },
        ...Array.from({ length: worktreeCount - 3 }, (_, i) => ({
          path: `/tmp/repo-narrow/wt-${i}`,
          head: `head-${i}`,
          branch: `refs/heads/b-${i}`,
          isBare: false,
          isMainWorktree: false
        }))
      ]
      const metaByHost: Record<string, WorktreeMeta> = {
        'repo-narrow::/tmp/repo-narrow': mergeWorktreeMetaForWrite(undefined, {
          displayName: 'main',
          instanceId: 'inst-main',
          comment: 'before'
        })
      }
      const partialStore = {
        getSettings: () => liveSettings,
        getRepos: () => [testRepo],
        getRepo: (id: string) => (id === testRepo.id ? testRepo : undefined),
        getRepoRegistrations: (id: string) => (id === testRepo.id ? [testRepo] : []),
        getProjectHostSetups: () => [],
        getAllWorktreeMeta: () => metaByHost,
        getWorktreeMeta: (id: string) => metaByHost[id],
        getWorktreeMetaForHost: (id: string) => metaByHost[id],
        setWorktreeMeta: (target: { id: string }, updates: Partial<WorktreeMeta>) => {
          const next = mergeWorktreeMetaForWrite(metaByHost[target.id], updates)
          metaByHost[target.id] = next
          return next
        },
        onStateWritten: (listener: (domains?: readonly string[]) => void) => {
          stateListeners.add(listener)
          return () => {
            stateListeners.delete(listener)
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies store methods used by buildDetectedGitWorktreesAsync.
      const narrowStore = partialStore as unknown as Store
      const fallback = vi.fn(() => buildDetectedGitWorktrees(narrowStore, testRepo, rows))

      const promise = buildDetectedGitWorktreesAsync(narrowStore, testRepo, rows, {
        isCurrent: () => true,
        fallback
      })
      await started

      if (mutation === 'unrelated-comment-and-theme') {
        metaByHost['repo-narrow::/tmp/repo-narrow'] = {
          ...metaByHost['repo-narrow::/tmp/repo-narrow'],
          comment: 'after-edit',
          isPinned: true
        }
        liveSettings = { ...liveSettings, theme: 'dark' }
        for (const listener of stateListeners) {
          listener(['worktreeMeta', 'settings'])
        }
      } else if (mutation === 'duplicate-existence') {
        metaByHost['repo-narrow::/tmp/repo-narrow/dup/'] = mergeWorktreeMetaForWrite(undefined, {
          displayName: 'dup-trailing'
        })
        for (const listener of stateListeners) {
          listener(['worktreeMeta'])
        }
      } else if (mutation === 'strong-orca') {
        metaByHost['repo-narrow::/tmp/repo-narrow'] = {
          ...metaByHost['repo-narrow::/tmp/repo-narrow'],
          orcaCreatedAt: 1234
        }
        for (const listener of stateListeners) {
          listener(['worktreeMeta'])
        }
      } else {
        liveSettings = { ...liveSettings, workspaceDir: '/tmp/wt-other' }
        for (const listener of stateListeners) {
          listener(['settings'])
        }
      }

      releaseReply()
      const result = await promise
      return { result, fallbackCalls: fallback.mock.calls.length }
    }

    const smallUnrelated = await runCase(10, 'unrelated-comment-and-theme')
    const largeUnrelated = await runCase(100, 'unrelated-comment-and-theme')
    expect(smallUnrelated.fallbackCalls).toBe(0)
    expect(largeUnrelated.fallbackCalls).toBe(0)
    expect(smallUnrelated.result?.find((w) => w.path === '/tmp/repo-narrow')?.comment).toBe(
      'after-edit'
    )
    expect(smallUnrelated.result?.find((w) => w.path === '/tmp/repo-narrow')?.isPinned).toBe(true)

    const dupExists = await runCase(10, 'duplicate-existence')
    expect(dupExists.fallbackCalls).toBe(1)
    expect(dupExists.result?.some((w) => w.path === '/tmp/repo-narrow/dup/')).toBe(true)

    const strongOrca = await runCase(10, 'strong-orca')
    expect(strongOrca.fallbackCalls).toBe(1)

    const wsDir = await runCase(10, 'workspace-dir')
    expect(wsDir.fallbackCalls).toBe(1)
  })
})
