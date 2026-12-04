import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  UtilityWorkerHostPausedError,
  type HostedWorkerThread
} from '../../../utility-worker-host/utility-worker-host-protocol'
import type { Store } from '../../../persistence/loading-store/store'
import { buildDetectedGitWorktreesAsync } from '../../../ipc/worktrees/listing/hosted-detected-git-worktrees'
import { buildDetectedGitWorktrees } from '../../../ipc/worktrees/listing/ssh-worktree-fallback'
import type { BuildDetectedGitWorktreesRequest } from './worktree-catalog-worker-protocol'
import {
  hasLiveWorktreeCatalogWorker,
  isWorktreeCatalogHostAvailable,
  requestDetectedGitWorktreesFromWorker,
  setWorktreeCatalogWorkerSpawner,
  shutdownWorktreeCatalogWorkerTransport
} from './worktree-catalog-host-transport'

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

class FakeWorker extends EventEmitter implements HostedWorkerThread {
  posted: BuildDetectedGitWorktreesRequest[] = []
  terminated = 0
  unreferenced = false
  throwOnPost: Error | null = null

  postMessage(message: unknown): void {
    if (this.throwOnPost) {
      throw this.throwOnPost
    }
    if (isDetectedRequest(message)) {
      this.posted.push(message)
    }
  }

  ref(): void {}

  unref(): void {
    this.unreferenced = true
  }

  terminate(): Promise<number> {
    this.terminated += 1
    return Promise.resolve(0)
  }
}

const sampleRepo: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#3b82f6',
  addedAt: 0,
  kind: 'git'
}

const sampleSettingsPartial: Pick<
  GlobalSettings,
  'worktreeVisibilityDefaults' | 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
> = {
  worktreeVisibilityDefaults: { external: 'show' },
  workspaceDir: '/tmp/wt',
  nestWorkspaces: false,
  workspaceDirHistory: []
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies all settings fields read by detected worktree listing
const sampleSettings = sampleSettingsPartial as GlobalSettings

const sampleGitWorktree: GitWorktreeInfo = {
  path: '/tmp/repo-1',
  head: 'abc1234',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true
}

function makeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: 'repo-1',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...overrides
  }
}

function makeFakeStore(options: {
  repos?: Repo[]
  metaByHost?: Record<string, WorktreeMeta>
  allMeta?: Record<string, WorktreeMeta>
}): Store {
  const repos = options.repos ?? [sampleRepo]
  const metaByHost = options.metaByHost ?? {}
  const allMeta = options.allMeta ?? {}
  const partial = {
    getSettings: () => sampleSettings,
    getRepos: () => repos,
    getProjectHostSetups: () => [],
    getAllWorktreeMeta: () => allMeta,
    getWorktreeMeta: (id: string) => allMeta[id],
    getWorktreeMetaForHost: (id: string) => metaByHost[id],
    setWorktreeMeta: (_target: { id: string }, updates: Partial<WorktreeMeta>) => makeMeta(updates)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements all Store methods exercised by buildDetectedGitWorktreesAsync
  return partial as unknown as Store
}

afterEach(() => {
  vi.useRealTimers()
  setWorktreeCatalogWorkerSpawner(null)
})

describe('worktree-catalog-host-transport', () => {
  it('recovers via in-process fallback when worker dies mid-listing, then serves the next request on a fresh worker', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const store = makeFakeStore({
      metaByHost: {
        'repo-1::/tmp/repo-1': makeMeta({
          displayName: 'Live Renamed',
          isPinned: true,
          lastActivityAt: 100,
          instanceId: 'inst-1',
          hostId: 'local',
          projectId: 'proj-1',
          projectHostSetupId: 'setup-1'
        })
      }
    })

    const firstListing = buildDetectedGitWorktreesAsync(
      store,
      sampleRepo,
      [sampleGitWorktree],
      () => buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
    )
    expect(workers).toHaveLength(1)
    expect(hasLiveWorktreeCatalogWorker()).toBe(true)

    workers[0].emit('exit', 137)
    const fallbackRows = await firstListing
    expect(fallbackRows).toHaveLength(1)
    expect(fallbackRows[0].displayName).toBe('Live Renamed')
    expect(fallbackRows[0].isPinned).toBe(true)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)

    const released = vi.fn()
    const secondPromise = requestDetectedGitWorktreesFromWorker({
      repo: sampleRepo,
      settings: sampleSettingsPartial,
      gitWorktrees: [sampleGitWorktree],
      metaById: {},
      hostSetupOwnership: { projectId: 'proj-1', hostId: 'local', projectHostSetupId: 'setup-1' }
    })
    expect(workers).toHaveLength(2)
    const sent = workers[1].posted[0]
    workers[1].emit(
      'message',
      {
        type: 'listing:buildDetectedGitResult',
        reqId: sent.reqId,
        detected: fallbackRows,
        backfillNeededIds: []
      },
      released
    )
    const hostedResult = await secondPromise
    expect(hostedResult.detected).toHaveLength(1)
    expect(released).toHaveBeenCalledTimes(1)
  })

  it('retires the idle worker after grace period, enforces request timeout, and respects shutdown guard', async () => {
    vi.useFakeTimers()
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const payload = {
      repo: sampleRepo,
      settings: sampleSettingsPartial,
      gitWorktrees: [sampleGitWorktree],
      metaById: {},
      hostSetupOwnership: { projectId: 'proj-1' }
    }

    const req = requestDetectedGitWorktreesFromWorker(payload)
    const sent = workers[0].posted[0]
    workers[0].emit('message', {
      type: 'listing:buildDetectedGitResult',
      reqId: sent.reqId,
      detected: [],
      backfillNeededIds: []
    })
    await req
    expect(hasLiveWorktreeCatalogWorker()).toBe(true)

    vi.advanceTimersByTime(15_000)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)
    expect(workers[0].terminated).toBe(1)

    const hung = requestDetectedGitWorktreesFromWorker(payload)
    vi.advanceTimersByTime(15_000)
    await expect(hung).rejects.toThrow(/timed out/i)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)

    const duringQuit = requestDetectedGitWorktreesFromWorker(payload)
    shutdownWorktreeCatalogWorkerTransport()
    await expect(duringQuit).rejects.toThrow(/shutting down/i)
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow(/unavailable/i)
  })

  it('caps repeated unexpected exits into degraded cooldown and rolls back sync postMessage errors', async () => {
    const workers: FakeWorker[] = []
    const payload = {
      repo: sampleRepo,
      settings: sampleSettingsPartial,
      gitWorktrees: [sampleGitWorktree],
      metaById: {},
      hostSetupOwnership: { projectId: 'proj-1' }
    }

    const first = new FakeWorker()
    first.throwOnPost = new Error('clone failed')
    setWorktreeCatalogWorkerSpawner(() => first)
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow('clone failed')

    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })
    for (let i = 0; i < 5; i += 1) {
      const attempt = requestDetectedGitWorktreesFromWorker(payload)
      workers.at(-1)!.emit('exit', 1)
      await expect(attempt).rejects.toThrow(/exited/)
    }
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    const countBefore = workers.length
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow(/unavailable/i)
    expect(workers.length).toBe(countBefore)

    // Paused host disables transport immediately so subsequent listings skip worker prep.
    let spawnAttempts = 0
    setWorktreeCatalogWorkerSpawner(() => {
      spawnAttempts += 1
      throw new UtilityWorkerHostPausedError('paused')
    })
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow('paused')
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow(/unavailable/i)
    expect(spawnAttempts).toBe(1)
  })

  it('does not leak unstamped legacy metadata across multi-host repos in buildDetectedGitWorktreesAsync', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const remoteTwin: Repo = { ...sampleRepo, executionHostId: 'ssh:box-a', connectionId: 'box-a' }
    const store = makeFakeStore({
      repos: [sampleRepo, remoteTwin],
      allMeta: {
        'repo-1::/tmp/repo-1': makeMeta({
          displayName: 'Unstamped Legacy Other Host',
          comment: 'secret',
          isPinned: true,
          lastActivityAt: 10
        })
      }
    })

    const listing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], () =>
      buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
    )
    const sent = workers[0].posted[0]
    expect(sent.metaById['repo-1::/tmp/repo-1']).toBeUndefined()
    workers[0].emit('message', {
      type: 'listing:buildDetectedGitResult',
      reqId: sent.reqId,
      detected: [],
      backfillNeededIds: []
    })
    await listing
  })
})
