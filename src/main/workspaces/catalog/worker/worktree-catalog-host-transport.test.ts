import { EventEmitter } from 'node:events'
import { serialize } from 'node:v8'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import * as crossPlatformPath from '../../../../shared/file-access/cross-platform-path'
import {
  UtilityWorkerHostPausedError,
  type HostedWorkerThread
} from '../../../utility-worker-host/utility-worker-host-protocol'
import type { Store } from '../../../persistence/loading-store/store'
import { buildDetectedGitWorktreesAsync } from '../../../ipc/worktrees/listing/hosted-detected-git-worktrees'
import { buildDetectedGitWorktrees } from '../../../ipc/worktrees/listing/ssh-worktree-fallback'
import { isCapturedRepoCurrent } from '../../../ipc/worktrees/listing/worktree-host-ownership'
import {
  META_FLAG_EXISTS,
  META_FLAG_STRONG_ORCA,
  type BuildDetectedGitWorktreesRequest
} from './worktree-catalog-worker-protocol'
import { createWorktreeCatalogWorkerProcessor } from './worktree-catalog-worker-entry'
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
  const partial = {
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
  }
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

  it('sends only listing flags and adds zero request bytes when externalConversations grow', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const worktrees: GitWorktreeInfo[] = Array.from({ length: 10 }, (_, idx) => ({
      path: `/tmp/repo-1/wt-${idx}`,
      head: `abc${idx}`,
      branch: `refs/heads/branch-${idx}`,
      isBare: false,
      isMainWorktree: idx === 0
    }))

    const runAndCaptureRequest = async (withConnectorPayload: boolean) => {
      const metaByHost: Record<string, WorktreeMeta> = {}
      for (let i = 0; i < worktrees.length; i += 1) {
        const id = `repo-1::${worktrees[i].path}`
        metaByHost[id] = makeMeta({
          displayName: `wt-${i}`,
          comment: withConnectorPayload ? 'secret-comment-'.repeat(500) : '',
          orcaCreatedAt: 100,
          instanceId: `inst-${i}`,
          hostId: 'local',
          ...(withConnectorPayload
            ? {
                externalConversations: [
                  {
                    source: 'slack' as const,
                    externalId: `C${i}:1700000000.000100`,
                    sessionId: `sess-${i}`,
                    agent: 'codex' as const,
                    paneKey: `pane-${i}`,
                    createdAt: 100,
                    mirrorHeld: [
                      {
                        event: { text: `heldMirrorPayload-${'X'.repeat(50_000)}` },
                        waiting: ['item-1']
                      }
                    ]
                  }
                ]
              }
            : {})
        })
      }
      const bloatedRepo: Repo = {
        ...sampleRepo,
        ...(withConnectorPayload
          ? {
              dictationTerms: [{ term: 'secret-dictation-term', heardAs: 'x' }],
              symlinkPaths: ['heavy-symlink-path']
            }
          : {})
      }
      const { store } = makeFakeStore({ repos: [bloatedRepo], metaByHost })
      const listing = buildDetectedGitWorktreesAsync(store, bloatedRepo, worktrees, {
        isCurrent: () => true,
        fallback: () => buildDetectedGitWorktrees(store, bloatedRepo, worktrees)
      })
      const worker = workers.at(-1)!
      const sent = worker.posted.at(-1)!
      worker.emit('message', {
        type: 'listing:buildDetectedGitResult',
        reqId: sent.reqId,
        rows: [],
        collapsedDuplicates: false
      })
      await listing
      return sent
    }

    const withoutConnectors = await runAndCaptureRequest(false)
    const withConnectors = await runAndCaptureRequest(true)

    const bytesWithout = serialize({ ...withoutConnectors, reqId: 0 }).byteLength
    const bytesWith = serialize({ ...withConnectors, reqId: 0 }).byteLength
    expect(bytesWith).toBe(bytesWithout)

    const serializedText = JSON.stringify(withConnectors)
    expect(serializedText).not.toContain('externalConversations')
    expect(serializedText).not.toContain('heldMirrorPayload')
    expect(serializedText).not.toContain('secret-comment-')
    expect(serializedText).not.toContain('secret-dictation-term')
    expect('metaById' in withConnectors).toBe(false)
  })

  it('reuses cached importedExternalWorktreePaths across structured-cloned worker requests without rebuilding the WeakMap index', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      const processor = createWorktreeCatalogWorkerProcessor()
      next.onRequest = (request) => {
        void processor.process(structuredClone(request)).then((response) => {
          next.emit('message', structuredClone(response))
        })
      }
      workers.push(next)
      return next
    })

    const importedPaths = Array.from({ length: 150 }, (_, i) => `/tmp/external/imported-${i}`)
    const repo: Repo = {
      ...sampleRepo,
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false,
      importedExternalWorktreePaths: importedPaths
    }
    const targetWorktree: GitWorktreeInfo = {
      path: importedPaths[42],
      head: 'abc1234',
      branch: 'refs/heads/imported',
      isBare: false,
      isMainWorktree: false
    }
    const { store } = makeFakeStore({
      repos: [repo],
      metaByHost: {
        [`repo-1::${targetWorktree.path}`]: makeMeta({
          instanceId: 'inst-imp',
          hostId: 'local'
        })
      }
    })

    const normalizeSpy = vi.spyOn(crossPlatformPath, 'normalizeRuntimePathForComparison')

    const first = await buildDetectedGitWorktreesAsync(store, repo, [targetWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, repo, [targetWorktree])
    })
    expect(first).toHaveLength(1)
    expect(first![0].visible).toBe(true)
    expect(workers[0].posted[0].importedPaths.kind).toBe('replace')
    const firstImportedNormalizations = normalizeSpy.mock.calls.filter(([p]) =>
      p.startsWith('/tmp/external/imported-')
    ).length
    // First listing normalizes all 150 imported paths to populate the worker WeakMap cache.
    expect(firstImportedNormalizations).toBeGreaterThanOrEqual(150)

    normalizeSpy.mockClear()

    // Second listing with the unchanged importedExternalWorktreePaths array sends a cached token only.
    const second = await buildDetectedGitWorktreesAsync(store, repo, [targetWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, repo, [targetWorktree])
    })
    expect(second).toHaveLength(1)
    expect(second![0].visible).toBe(true)
    expect(workers[0].posted[1].importedPaths.kind).toBe('cached')
    expect('paths' in workers[0].posted[1].importedPaths).toBe(false)
    // WeakMap cache hit inside worker: only targetWorktree.path itself is normalized, never the 150 imported paths.
    const secondOtherImportedNormalizations = normalizeSpy.mock.calls.filter(
      ([p]) => p.startsWith('/tmp/external/imported-') && p !== targetWorktree.path
    ).length
    expect(secondOtherImportedNormalizations).toBe(0)

    // Updating importedExternalWorktreePaths replaces the cached array with a new revision.
    const extraPath = '/tmp/external/newly-imported'
    const updatedRepo: Repo = {
      ...repo,
      importedExternalWorktreePaths: [...importedPaths, extraPath]
    }
    const extraWorktree: GitWorktreeInfo = {
      path: extraPath,
      head: 'def9999',
      branch: 'refs/heads/new-imp',
      isBare: false,
      isMainWorktree: false
    }
    const third = await buildDetectedGitWorktreesAsync(store, updatedRepo, [extraWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, updatedRepo, [extraWorktree])
    })
    expect(third![0].visible).toBe(true)
    expect(workers[0].posted[2].importedPaths.kind).toBe('replace')

    // After worker exit/restart, transport resends replace so the fresh worker populates its cache.
    workers[0].emit('exit', 137)
    const fourth = await buildDetectedGitWorktreesAsync(store, updatedRepo, [extraWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, updatedRepo, [extraWorktree])
    })
    expect(workers).toHaveLength(2)
    expect(workers[1].posted[0].importedPaths.kind).toBe('replace')
    expect(fourth![0].visible).toBe(true)
  })

  it('recovers via in-process fallback when worker dies mid-listing, then serves the next request on a fresh worker', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      workers.push(next)
      return next
    })

    const { store } = makeFakeStore({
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

    const firstListing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
    })
    expect(workers).toHaveLength(1)
    expect(hasLiveWorktreeCatalogWorker()).toBe(true)

    workers[0].emit('exit', 137)
    const fallbackRows = await firstListing
    expect(fallbackRows).toHaveLength(1)
    expect(fallbackRows![0].displayName).toBe('Live Renamed')
    expect(fallbackRows![0].isPinned).toBe(true)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)

    const released = vi.fn()
    const secondPromise = requestDetectedGitWorktreesFromWorker({
      repo: sampleRepo,
      settings: sampleSettingsPartial,
      gitWorktrees: [sampleGitWorktree],
      metaFlagsById: {}
    })
    expect(workers).toHaveLength(2)
    const sent = workers[1].posted[0]
    workers[1].emit(
      'message',
      {
        type: 'listing:buildDetectedGitResult',
        reqId: sent.reqId,
        rows: [],
        collapsedDuplicates: false
      },
      released
    )
    const hostedResult = await secondPromise
    expect(hostedResult.rows).toHaveLength(0)
    expect(released).toHaveBeenCalledTimes(1)
  })

  it('retires idle workers, terminates stuck workers on missed reply/exit events, and respects shutdown guard', async () => {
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
      metaFlagsById: {}
    }

    const req = requestDetectedGitWorktreesFromWorker(payload)
    const sent = workers[0].posted[0]
    workers[0].emit('message', {
      type: 'listing:buildDetectedGitResult',
      reqId: sent.reqId,
      rows: [],
      collapsedDuplicates: false
    })
    await req
    expect(hasLiveWorktreeCatalogWorker()).toBe(true)

    vi.advanceTimersByTime(15_000)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)
    expect(workers[0].terminated).toBe(1)

    // Missed-event path: worker neither replies nor emits exit; request timeout terminates and drops it.
    const hung = requestDetectedGitWorktreesFromWorker(payload)
    vi.advanceTimersByTime(15_000)
    await expect(hung).rejects.toThrow(/timed out/i)
    expect(hasLiveWorktreeCatalogWorker()).toBe(false)
    expect(workers[1].terminated).toBe(1)

    const duringQuit = requestDetectedGitWorktreesFromWorker(payload)
    shutdownWorktreeCatalogWorkerTransport()
    await expect(duringQuit).rejects.toThrow(/shutting down/i)
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow(/unavailable/i)
  })

  it('caps repeated unexpected exits, disables on paused host, rolls back sync postMessage errors, and isolates multi-host unstamped legacy metadata', async () => {
    const workers: FakeWorker[] = []
    const payload = {
      repo: sampleRepo,
      settings: sampleSettingsPartial,
      gitWorktrees: [sampleGitWorktree],
      metaFlagsById: {},
      importedExternalWorktreePaths: ['/tmp/ext-a']
    }

    const first = new FakeWorker()
    first.throwOnPost = new Error('clone failed')
    setWorktreeCatalogWorkerSpawner(() => first)
    await expect(requestDetectedGitWorktreesFromWorker(payload)).rejects.toThrow('clone failed')
    // Failed postMessage must not commit importedPaths as synced.
    first.throwOnPost = null
    const afterRollback = requestDetectedGitWorktreesFromWorker(payload)
    expect(first.posted[0].importedPaths.kind).toBe('replace')
    first.emit('message', {
      type: 'listing:buildDetectedGitResult',
      reqId: first.posted[0].reqId,
      rows: [],
      collapsedDuplicates: false
    })
    await afterRollback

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

    // Multi-host unstamped legacy metadata must not leak across hosts.
    const multiHostWorkers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      multiHostWorkers.push(next)
      return next
    })
    const remoteTwin: Repo = { ...sampleRepo, executionHostId: 'ssh:box-a', connectionId: 'box-a' }
    const { store } = makeFakeStore({
      repos: [sampleRepo, remoteTwin],
      allMeta: {
        'repo-1::/tmp/repo-1': makeMeta({
          displayName: 'Unstamped Legacy Other Host',
          orcaCreatedAt: 10
        })
      }
    })
    const listing = buildDetectedGitWorktreesAsync(store, sampleRepo, [sampleGitWorktree], {
      isCurrent: () => true,
      fallback: () => buildDetectedGitWorktrees(store, sampleRepo, [sampleGitWorktree])
    })
    const sent = multiHostWorkers[0].posted[0]
    expect(sent.metaFlagsById['repo-1::/tmp/repo-1']).toBeUndefined()
    multiHostWorkers[0].emit('message', {
      type: 'listing:buildDetectedGitResult',
      reqId: sent.reqId,
      rows: [],
      collapsedDuplicates: false
    })
    await listing
  })

  it('keeps repo-list scans constant O(1) across N and 10N discovery backfills while aborting if removed mid-backfill', async () => {
    const workers: FakeWorker[] = []
    setWorktreeCatalogWorkerSpawner(() => {
      const next = new FakeWorker()
      const processor = createWorktreeCatalogWorkerProcessor()
      next.onRequest = (request) => {
        void processor.process(structuredClone(request)).then((response) => {
          next.emit('message', structuredClone(response))
        })
      }
      workers.push(next)
      return next
    })

    const measureBackfill = async (worktreeCount: number, removeAtWrite?: number) => {
      const extraRepos: Repo[] = Array.from({ length: 20 }, (_, i) => ({
        ...sampleRepo,
        id: `other-${i}`,
        path: `/tmp/other-${i}`
      }))
      const liveRepos = [sampleRepo, ...extraRepos]
      const getReposSpy = vi.fn(() => [...liveRepos])
      const stateListeners = new Set<(domains?: readonly string[]) => void>()
      const metaByHost: Record<string, WorktreeMeta> = {}
      const allMeta: Record<string, WorktreeMeta> = {}
      let writes = 0
      const partialStore = {
        getSettings: () => sampleSettings,
        getRepos: getReposSpy,
        getRepo: (id: string) => liveRepos.find((r) => r.id === id),
        getRepoRegistrations: (id: string) => liveRepos.filter((r) => r.id === id),
        getProjectHostSetups: () => [],
        getAllWorktreeMeta: () => allMeta,
        getWorktreeMeta: (id: string) => allMeta[id],
        getWorktreeMetaForHost: (id: string) => metaByHost[id],
        setWorktreeMeta: (target: { id: string }, updates: Partial<WorktreeMeta>) => {
          writes += 1
          const next = makeMeta({ ...(metaByHost[target.id] ?? allMeta[target.id]), ...updates })
          metaByHost[target.id] = next
          allMeta[target.id] = next
          for (const listener of stateListeners) {
            listener(['worktreeMeta', 'worktreeMetaByIdentity', 'worktreeIdentityAliases'])
          }
          if (removeAtWrite !== undefined && writes === removeAtWrite) {
            liveRepos.shift()
            for (const listener of stateListeners) {
              listener(['repos', 'projects', 'worktreeMeta'])
            }
          }
          return next
        },
        onStateWritten: (listener: (domains?: readonly string[]) => void) => {
          stateListeners.add(listener)
          return () => {
            stateListeners.delete(listener)
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements all Store methods exercised by buildDetectedGitWorktreesAsync and isCapturedRepoCurrent
      const store = partialStore as unknown as Store
      const rows: GitWorktreeInfo[] = Array.from({ length: worktreeCount }, (_, i) => ({
        path: `/tmp/repo-1/wt-${i}`,
        head: `head-${i}`,
        branch: `refs/heads/b-${i}`,
        isBare: false,
        isMainWorktree: i === 0
      }))
      const isCurrentSpy = vi.fn(() => isCapturedRepoCurrent(store, sampleRepo))
      const result = await buildDetectedGitWorktreesAsync(store, sampleRepo, rows, {
        isCurrent: isCurrentSpy,
        fallback: () => buildDetectedGitWorktrees(store, sampleRepo, rows)
      })
      return {
        result,
        writes,
        getReposCalls: getReposSpy.mock.calls.length,
        isCurrentCalls: isCurrentSpy.mock.calls.length
      }
    }

    const small = await measureBackfill(10)
    const large = await measureBackfill(100)
    expect(small.result).toHaveLength(10)
    expect(large.result).toHaveLength(100)
    expect(small.writes).toBe(10)
    expect(large.writes).toBe(100)
    // Indexed repo lookup avoids full getRepos() copies/scans completely at both N and 10N.
    expect(small.getReposCalls).toBe(0)
    expect(large.getReposCalls).toBe(0)
    // Guard runs at entry + after await (plus after >100 yield if applicable), never per backfilled row.
    expect(small.isCurrentCalls).toBe(2)
    expect(large.isCurrentCalls).toBe(2)

    // Synchronous repo removal mid-backfill increments repoRev and aborts before the next row writes.
    const abortedMidBackfill = await measureBackfill(10, 2)
    expect(abortedMidBackfill.result).toBeNull()
    expect(abortedMidBackfill.writes).toBe(2)
  })
})
