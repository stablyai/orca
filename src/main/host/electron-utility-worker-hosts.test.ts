import { serialize } from 'node:v8'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { Repo } from '../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import type {
  UtilityWorkerHostRequest,
  UtilityWorkerPortEvent
} from '../utility-worker-host/utility-worker-host-protocol'
import { createWorktreeCatalogWorkerProcessor } from '../workspaces/catalog/worker/worktree-catalog-worker-entry'
import type { BuildDetectedGitWorktreesRequest } from '../workspaces/catalog/worker/worktree-catalog-worker-protocol'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  class FakePort extends EventEmitter {
    peer?: FakePort
    closed = false
    start(): void {}
    close(): void {
      if (this.closed) {
        return
      }
      this.closed = true
      this.peer?.emit('close')
    }
    postMessage(data: unknown): void {
      if (!this.closed) {
        this.peer?.emit('message', { data })
      }
    }
  }
  class FakeUtilityChild extends EventEmitter {
    posted: UtilityWorkerHostRequest[] = []
    killed = false
    stderr = new EventEmitter()
    constructor(readonly serviceName: string) {
      super()
    }
    postMessage(message: UtilityWorkerHostRequest): void {
      this.posted.push(message)
    }
    kill(): boolean {
      this.killed = true
      return true
    }
  }
  class FakeInProcessWorker extends EventEmitter {
    terminated = 0
    onPost?: (message: BuildDetectedGitWorktreesRequest) => void
    constructor(
      readonly filename: string | URL,
      readonly name: string
    ) {
      super()
    }
    postMessage(message: BuildDetectedGitWorktreesRequest): void {
      this.onPost?.(message)
    }
    ref(): void {}
    unref(): void {}
    terminate(): Promise<number> {
      this.terminated += 1
      this.emit('exit', 0)
      return Promise.resolve(0)
    }
  }
  const children: FakeUtilityChild[] = []
  const portPairs: { port1: FakePort; port2: FakePort }[] = []
  const inProcessWorkers: FakeInProcessWorker[] = []
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    FakePort,
    FakeUtilityChild,
    FakeInProcessWorker,
    children,
    portPairs,
    inProcessWorkers,
    ipcHandlers,
    appEmitter: new EventEmitter()
  }
})

vi.mock('electron', () => ({
  app: mocks.appEmitter,
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    removeHandler: (channel: string) => {
      mocks.ipcHandlers.delete(channel)
    },
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.ipcHandlers.set(channel, handler)
    }
  },
  utilityProcess: {
    fork: (_entry: string, _args: string[], options?: { serviceName?: string }) => {
      const child = new mocks.FakeUtilityChild(options?.serviceName ?? '')
      mocks.children.push(child)
      return child
    }
  },
  MessageChannelMain: class {
    port1 = new mocks.FakePort()
    port2 = new mocks.FakePort()
    constructor() {
      this.port1.peer = this.port2
      this.port2.peer = this.port1
      mocks.portPairs.push({ port1: this.port1, port2: this.port2 })
    }
  }
}))

vi.mock('../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: (filename: string | URL, options: { name: string }) => {
    const worker = new mocks.FakeInProcessWorker(filename, options.name)
    const processor = createWorktreeCatalogWorkerProcessor()
    worker.onPost = (message: BuildDetectedGitWorktreesRequest) => {
      void processor
        .process(structuredClone(message))
        .then((response) => worker.emit('message', structuredClone(response)))
    }
    mocks.inProcessWorkers.push(worker)
    return worker
  }
}))

vi.mock('../observability', () => ({
  resolveObservabilityConsent: () => ({ localFileEnabled: false })
}))

import { installElectronHeavyWorkerHost } from './electron-utility-worker-hosts'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import {
  heavyWorkersPauseMessage,
  retryHeavyWorkers,
  spawnHeavyWorker
} from '../utility-worker-host/heavy-worker-spawn'
import { buildDetectedGitWorktreesAsync } from '../ipc/worktrees/listing/hosted-detected-git-worktrees'
import { readWorktreeStats } from '../ipc/worktrees/stat-worker/worktree-stat-client'
import {
  hasLiveWorktreeCatalogWorker,
  isWorktreeCatalogHostAvailable,
  requestDetectedGitWorktreesFromWorker,
  setWorktreeCatalogWorkerSpawner
} from '../workspaces/catalog/worker/worktree-catalog-host-transport'

const sampleRepo: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git'
}

function makeFakeStore(): Store {
  const partialStore = {
    getSettings: () => ({
      worktreeVisibilityDefaults: undefined,
      workspaceDir: '/tmp/workspaces',
      nestWorkspaces: false,
      workspaceDirHistory: []
    }),
    getRepos: () => [sampleRepo],
    getRepo: (id: string) => (id === sampleRepo.id ? sampleRepo : undefined),
    getRepoRegistrations: (id: string) => (id === sampleRepo.id ? [sampleRepo] : []),
    getProjectHostSetups: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: () => undefined,
    setWorktreeMeta: () => ({
      displayName: 'wt',
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      instanceId: 'inst-1'
    }),
    onStateWritten: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements Store methods used by buildDetectedGitWorktreesAsync
  return partialStore as unknown as Store
}

function makeWorktrees(count: number): GitWorktreeInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `/tmp/repo-1/wt-${i}`,
    head: `head-${i}`,
    branch: `refs/heads/b-${i}`,
    isBare: false,
    isMainWorktree: i === 0
  }))
}

afterEach(() => {
  vi.useRealTimers()
  setWorktreeCatalogWorkerSpawner(null)
  mocks.children.length = 0
  mocks.portPairs.length = 0
  mocks.inProcessWorkers.length = 0
  mocks.ipcHandlers.clear()
  mocks.appEmitter.removeAllListeners()
})

describe('installElectronHeavyWorkerHost worktree catalog folding', () => {
  it('shares one heavy utility host with a per-spawn catalog budget, keeps catalog off main when unrelated heavy workers pause it, and shuts down on quit', async () => {
    installElectronHeavyWorkerHost()
    expect(isWorktreeCatalogHostAvailable()).toBe(true)

    const store = makeFakeStore()
    const processor = createWorktreeCatalogWorkerProcessor()
    const fallbackSpy = vi.fn(() => {
      throw new Error('catalog classification must stay off main')
    })

    // Start a heavy worker and a catalog listing; both share the single heavy utility process.
    const scanWorker = spawnHeavyWorker('/tmp/workspace-space-scan-worker-entry.js', {
      name: 'orca-workspace-space-scan'
    })
    const firstRows = makeWorktrees(750)
    const firstListing = buildDetectedGitWorktreesAsync(store, sampleRepo, firstRows, {
      isCurrent: () => true,
      fallback: fallbackSpy
    })
    // Wait past the >100 yield so the catalog request posts.
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(mocks.children).toHaveLength(1)
    expect(mocks.children[0]!.serviceName).toBe(HEAVY_WORKER_HOST_NAME)
    const child0 = mocks.children[0]!
    child0.emit('message', { type: 'ready' })

    const spawns = child0.posted.filter((msg) => msg.type === 'spawn')
    expect(spawns).toHaveLength(2)
    expect(spawns[0]).toMatchObject({ name: 'orca-workspace-space-scan' })
    expect(spawns[0]?.relayBudgetBytes).toBeUndefined()
    expect(spawns[1]).toMatchObject({
      name: 'orca-worktree-catalog',
      relayBudgetBytes: 32 * 2 ** 20
    })

    // Wire the hosted catalog port to the real processor so hosted listings complete end-to-end.
    const catalogPort = mocks.portPairs[1]!.port1
    catalogPort.on(
      'message',
      ({ data }: { data: { type: string; message?: BuildDetectedGitWorktreesRequest } }) => {
        if (data.type === 'post' && data.message) {
          void processor.process(structuredClone(data.message)).then((response) =>
            catalogPort.postMessage({
              type: 'message',
              bytes: serialize(response),
              more: false,
              seq: 1
            } satisfies UtilityWorkerPortEvent)
          )
        }
      }
    )
    // Replay the initial post that arrived before our test listener attached.
    void processor
      .process({
        type: 'listing:buildDetectedGit',
        reqId: 1,
        repo: {
          id: sampleRepo.id,
          path: sampleRepo.path,
          displayName: sampleRepo.displayName,
          addedAt: sampleRepo.addedAt,
          kind: sampleRepo.kind
        },
        settings: store.getSettings(),
        gitWorktrees: firstRows,
        metaFlagsById: {},
        importedPaths: { kind: 'empty', cacheKey: 'local\u0000repo-1' }
      })
      .then((response) =>
        catalogPort.postMessage({
          type: 'message',
          bytes: serialize(response),
          more: false,
          seq: 1
        } satisfies UtilityWorkerPortEvent)
      )

    const initialResult = await firstListing
    expect(initialResult).toHaveLength(750)
    expect(fallbackSpy).not.toHaveBeenCalled()

    // Induce 3 unrelated non-catalog heavy-worker OOMs so the heavy host latches paused.
    scanWorker.on('error', () => {})
    mocks.portPairs[0]!.port1.postMessage({
      type: 'error',
      error: { name: 'Error', message: 'heap limit', code: 'ERR_WORKER_OUT_OF_MEMORY' }
    } satisfies UtilityWorkerPortEvent)
    mocks.portPairs[0]!.port1.postMessage({
      type: 'exit',
      code: 1
    } satisfies UtilityWorkerPortEvent)
    for (let i = 0; i < 2; i += 1) {
      const heavy = spawnHeavyWorker('/tmp/claude-conversation-fork-worker-entry.js', {
        name: 'orca-claude-rewind-transcript'
      })
      heavy.on('error', () => {})
      const pair = mocks.portPairs.at(-1)!
      pair.port1.postMessage({
        type: 'error',
        error: { name: 'Error', message: 'heap limit', code: 'ERR_WORKER_OUT_OF_MEMORY' }
      } satisfies UtilityWorkerPortEvent)
      pair.port1.postMessage({ type: 'exit', code: 1 } satisfies UtilityWorkerPortEvent)
    }

    expect(heavyWorkersPauseMessage()).not.toBeNull()
    expect(isWorktreeCatalogHostAvailable()).toBe(true)

    // Healthy live catalog worker continues serving off-main without falling back to main.
    const whileAlive = await buildDetectedGitWorktreesAsync(store, sampleRepo, firstRows, {
      isCurrent: () => true,
      fallback: fallbackSpy
    })
    expect(whileAlive).toHaveLength(750)
    expect(fallbackSpy).not.toHaveBeenCalled()

    // Even after the hosted catalog worker retires while the heavy host is still paused,
    // fresh listings at W=750 and W=7,500 run on an in-process worker thread (0 main fallback).
    catalogPort.postMessage({ type: 'exit', code: 0 } satisfies UtilityWorkerPortEvent)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)

    const paused750 = await buildDetectedGitWorktreesAsync(store, sampleRepo, makeWorktrees(750), {
      isCurrent: () => true,
      fallback: fallbackSpy
    })
    const paused7500 = await buildDetectedGitWorktreesAsync(
      store,
      sampleRepo,
      makeWorktrees(7_500),
      {
        isCurrent: () => true,
        fallback: fallbackSpy
      }
    )
    expect(paused750).toHaveLength(750)
    expect(paused7500).toHaveLength(7_500)
    expect(fallbackSpy).not.toHaveBeenCalled()
    expect(mocks.inProcessWorkers).toHaveLength(1)
    expect(mocks.inProcessWorkers[0]!.name).toBe('orca-worktree-catalog')

    const request = {
      repo: {
        id: sampleRepo.id,
        path: sampleRepo.path,
        displayName: sampleRepo.displayName,
        addedAt: sampleRepo.addedAt,
        kind: sampleRepo.kind
      },
      settings: store.getSettings(),
      gitWorktrees: makeWorktrees(1),
      metaFlagsById: {}
    }
    const fallbackInFlight = requestDetectedGitWorktreesFromWorker(request)

    // Retry routes new work to the host while the fallback finishes its last request.
    retryHeavyWorkers()
    expect(heavyWorkersPauseMessage()).toBeNull()
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)

    const hostedAgain = requestDetectedGitWorktreesFromWorker(request)
    expect(mocks.inProcessWorkers).toHaveLength(1)
    expect(child0.posted.findLast((msg) => msg.type === 'spawn')).toMatchObject({
      name: 'orca-worktree-catalog',
      relayBudgetBytes: 32 * 2 ** 20
    })
    expect((await fallbackInFlight).rows).toHaveLength(1)
    expect(mocks.inProcessWorkers[0]!.terminated).toBe(1)

    // App will-quit disables catalog transport permanently, even after a late retry.
    mocks.appEmitter.emit('will-quit')
    await expect(hostedAgain).rejects.toThrow(/shutting down/i)
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    retryHeavyWorkers()
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
  })

  it('runs worktree stat reads locally without spawning the heavy utility host', async () => {
    installElectronHeavyWorkerHost()
    const result = await readWorktreeStats({
      type: 'directory',
      path: '/nonexistent-orca-item-702-stat-path'
    })
    expect(result).toEqual({ type: 'directory', exists: false })
    expect(mocks.children).toHaveLength(0)
    expect(mocks.inProcessWorkers).toHaveLength(0)
  })
})
