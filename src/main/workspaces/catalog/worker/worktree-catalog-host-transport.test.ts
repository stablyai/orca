import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import type { Store } from '../../../persistence/loading-store/store'
import { buildDetectedGitWorktreesAsync } from '../../../ipc/worktrees/listing/hosted-detected-git-worktrees'
import { buildDetectedGitWorktrees } from '../../../ipc/worktrees/listing/ssh-worktree-fallback'
import {
  META_FLAG_EXISTS,
  META_FLAG_STRONG_ORCA,
  type BuildDetectedGitWorktreesRequest
} from './worktree-catalog-worker-protocol'
import { createWorktreeCatalogWorkerProcessor } from './worktree-catalog-worker-entry'
import { setWorktreeCatalogWorkerSpawner } from './worktree-catalog-host-transport'
import { withCatalogReads } from '../../../runtime/construction/test-context/catalog-reads-fixture'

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
  onRequest?: (request: BuildDetectedGitWorktreesRequest) => void

  postMessage(message: unknown): void {
    if (this.throwOnPost) {
      throw this.throwOnPost
    }
    if (isDetectedRequest(message)) {
      this.posted.push(message)
      this.onRequest?.(message)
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
  settings?: GlobalSettings
  withStateWriteListener?: boolean
}): {
  store: Store
  metaByHost: Record<string, WorktreeMeta>
  setWorktreeMetaSpy: ReturnType<typeof vi.fn>
  emitStateWritten: (domains?: readonly string[]) => void
} {
  const repos = options.repos ?? [sampleRepo]
  const metaByHost = options.metaByHost ?? {}
  const allMeta = options.allMeta ?? {}
  const stateWriteListeners = new Set<(domains?: readonly string[]) => void>()
  const setWorktreeMetaSpy = vi.fn((target: { id: string }, updates: Partial<WorktreeMeta>) => {
    const next = makeMeta({ ...(metaByHost[target.id] ?? allMeta[target.id]), ...updates })
    metaByHost[target.id] = next
    allMeta[target.id] = next
    for (const listener of stateWriteListeners) {
      listener(['worktreeMeta', 'worktreeMetaByIdentity', 'worktreeIdentityAliases'])
    }
    return next
  })
  const partial = withCatalogReads({
    getSettings: () => options.settings ?? sampleSettings,
    getRepos: () => repos,
    getProjectHostSetups: () => [],
    getAllWorktreeMeta: () => allMeta,
    getWorktreeMeta: (id: string) => allMeta[id],
    getWorktreeMetaForHost: (id: string) => metaByHost[id],
    setWorktreeMeta: setWorktreeMetaSpy,
    ...(options.withStateWriteListener !== false
      ? {
          onStateWritten: (listener: (domains?: readonly string[]) => void) => {
            stateWriteListeners.add(listener)
            return () => {
              stateWriteListeners.delete(listener)
            }
          }
        }
      : {})
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements all Store methods exercised by buildDetectedGitWorktreesAsync
    store: partial as unknown as Store,
    metaByHost,
    setWorktreeMetaSpy,
    emitStateWritten: (domains) => {
      for (const listener of stateWriteListeners) {
        listener(domains)
      }
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  setWorktreeCatalogWorkerSpawner(null)
})

describe('worktree-catalog-host-transport', () => {
  it('merges worker computed rows with live metadata so concurrent pin, comment, and ownership edits are never overwritten', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const externalWorktree: GitWorktreeInfo = {
      path: '/tmp/external/wt-1',
      head: 'def5678',
      branch: 'refs/heads/feature-a',
      isBare: false,
      isMainWorktree: false
    }
    const repo: Repo = {
      ...sampleRepo,
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false
    }
    const mainId = 'repo-1::/tmp/repo-1'
    const externalId = 'repo-1::/tmp/external/wt-1'

    const { store } = makeFakeStore({
      repos: [repo],
      metaByHost: {
        [mainId]: makeMeta({
          displayName: 'Original Name',
          comment: 'before',
          isPinned: false,
          instanceId: 'inst-1',
          hostId: 'local',
          projectId: 'proj-1',
          projectHostSetupId: 'setup-1',
          orcaCreatedAt: 10
        }),
        [externalId]: makeMeta({
          displayName: 'External',
          comment: '',
          isPinned: false,
          instanceId: 'inst-2',
          hostId: 'local',
          projectId: 'proj-1',
          projectHostSetupId: 'setup-1'
        })
      }
    })

    const processor = createWorktreeCatalogWorkerProcessor()
    const pinFallback = vi.fn(() =>
      buildDetectedGitWorktrees(store, repo, [sampleGitWorktree, externalWorktree])
    )
    const pendingPinListing = buildDetectedGitWorktreesAsync(
      store,
      repo,
      [sampleGitWorktree, externalWorktree],
      {
        isCurrent: () => true,
        fallback: pinFallback
      }
    )

    expect(workers).toHaveLength(1)
    const sent = workers[0].posted[0]
    expect(sent.metaFlagsById[mainId]).toBe(META_FLAG_EXISTS | META_FLAG_STRONG_ORCA)
    expect(sent.metaFlagsById[externalId]).toBe(META_FLAG_EXISTS)

    // Compute worker reply from the pre-edit snapshot while concurrent pin/comment edits land on main.
    const computedReply = await processor.process(structuredClone(sent))
    expect(computedReply.type).toBe('listing:buildDetectedGitResult')
    if (computedReply.type !== 'listing:buildDetectedGitResult') {
      return
    }
    expect(computedReply.rows).toHaveLength(2)
    expect(computedReply.rows[1].ownership).toBe('external')
    expect(computedReply.rows[1].visible).toBe(false)
    // Worker reply carries computed listing fields only, never WorktreeMeta pin/comment values.
    expect('isPinned' in computedReply.rows[0]).toBe(false)
    expect('comment' in computedReply.rows[0]).toBe(false)

    // Concurrent pin and comment edit lands while the worker request is still in flight.
    store.setWorktreeMeta(hostWorktreeTarget({ id: mainId, hostId: 'local' }), {
      isPinned: true,
      comment: 'after'
    })

    workers[0].emit('message', structuredClone(computedReply))
    const pinRows = await pendingPinListing
    expect(pinFallback).not.toHaveBeenCalled()
    expect(pinRows).toHaveLength(2)
    expect(pinRows![0].isPinned).toBe(true)
    expect(pinRows![0].comment).toBe('after')

    // Concurrent ownership-changing edit (adding orcaCreatedAt) also takes effect instead of staying hidden.
    const pendingPromoteListing = buildDetectedGitWorktreesAsync(
      store,
      repo,
      [sampleGitWorktree, externalWorktree],
      {
        isCurrent: () => true,
        fallback: () =>
          buildDetectedGitWorktrees(store, repo, [sampleGitWorktree, externalWorktree])
      }
    )
    const sent2 = workers[0].posted[1]
    const reply2 = await processor.process(structuredClone(sent2))
    store.setWorktreeMeta(hostWorktreeTarget({ id: externalId, hostId: 'local' }), {
      orcaCreatedAt: 500,
      isPinned: true,
      comment: 'promoted'
    })
    workers[0].emit('message', structuredClone(reply2))
    const promotedRows = await pendingPromoteListing
    expect(promotedRows).toHaveLength(2)
    expect(promotedRows![1].ownership).toBe('orca-managed')
    expect(promotedRows![1].visible).toBe(true)
    expect(promotedRows![1].isPinned).toBe(true)
    expect(promotedRows![1].comment).toBe('promoted')
  })

  it('never runs discovery backfill or fallback writes after the project is removed while pending', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const processor = createWorktreeCatalogWorkerProcessor()

    // Case 1: worker succeeds after project removal, with a visible row that would need discovery backfill.
    {
      const { store, setWorktreeMetaSpy } = makeFakeStore({ metaByHost: {} })
      let current = true
      const fallback = vi.fn(() =>
        buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
      )
      const listing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], {
        isCurrent: () => current,
        fallback
      })
      const sent = workers.at(-1)!.posted.at(-1)!
      const reply = await processor.process(structuredClone(sent))
      current = false
      workers.at(-1)!.emit('message', structuredClone(reply))
      expect(await listing).toBeNull()
      expect(setWorktreeMetaSpy).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
    }

    // Case 2: worker crashes after project removal — zero fallback projections, zero recreated metadata.
    {
      const { store, setWorktreeMetaSpy } = makeFakeStore({ metaByHost: {} })
      let current = true
      const fallback = vi.fn(() =>
        buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
      )
      const listing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], {
        isCurrent: () => current,
        fallback
      })
      current = false
      workers.at(-1)!.emit('exit', 137)
      expect(await listing).toBeNull()
      expect(setWorktreeMetaSpy).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
    }

    // Case 3: worker times out after project removal — zero fallback projections, zero recreated metadata.
    {
      vi.useFakeTimers()
      const { store, setWorktreeMetaSpy } = makeFakeStore({ metaByHost: {} })
      let current = true
      const fallback = vi.fn(() =>
        buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
      )
      const listing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], {
        isCurrent: () => current,
        fallback
      })
      current = false
      vi.advanceTimersByTime(15_000)
      expect(await listing).toBeNull()
      expect(setWorktreeMetaSpy).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
      vi.useRealTimers()
    }
  })
})
