import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type {
  WORKSPACE_CLEANUP_IPC_CHANNELS,
  WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS
} from '../../shared/backend/backend-worktree-ipc-channels'
import { TOPO_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { WORKSPACE_CLEANUP_CLASSIFIER_VERSION } from '../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRun } from '../../shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceSpaceAnalysis } from '../../shared/workspace-disk-space/workspace-space-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { TopoRuntimeService } from '../runtime/topo-runtime'
import * as cleanupScan from '../ipc/workspace-cleanup/workspace-cleanup-scan'
import { WorkspaceCleanupScanCancelledError } from '../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import * as spaceAnalysis from '../workspaces/space-analysis/workspace-space-analysis'
import { WorkspaceSpaceScanCancelledError } from '../workspaces/space-analysis/workspace-space-scan-control'
import { sidecarSnapshotFile, withSidecarSnapshotQueue } from '../filesystem/sidecar-snapshot-file'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'

const SIDECAR_SNAPSHOT_FILES = [
  'topo-workspace-cleanup-scan.json',
  'topo-workspace-space-analysis.json',
  'topo-workspace-space-analysis-host.json'
] as const

vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend cleanup/space loaded desktop window routing')
})
vi.mock('electron', () => {
  throw new Error('Backend cleanup/space loaded Electron')
})

async function createBackendFixture(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  testState.dir = dir
  const store = createStore()
  const runtime = new TopoRuntimeService(store)
  const senderEvents: unknown[] = []
  const broadcastEvents: unknown[] = []
  const host = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, args) => senderEvents.push([senderId, channel, ...args])
  })
  const dispose = registerBackendCatalogIpcHandlers({
    registrar: host.registrar,
    runtime,
    store,
    userDataPath: dir,
    rewatchMountedPaths: () => {},
    hostSend: async (senderId, channel, args) => {
      broadcastEvents.push([senderId, channel, ...args])
    }
  })
  return {
    dir,
    store,
    runtime,
    host,
    senderEvents,
    broadcastEvents,
    dispose,
    async close() {
      await dispose()
      host.dispose()
      await closeTestStores()
      // Drain fire-and-forget sidecar snapshot writes before deleting the temp directory.
      await import('../workspaces/cleanup/workspace-cleanup-scan-snapshot')
      await new Promise<void>((resolve) => setImmediate(resolve))
      await Promise.all(
        SIDECAR_SNAPSHOT_FILES.map((name) =>
          withSidecarSnapshotQueue(sidecarSnapshotFile(dir, name), async () => {})
        )
      )
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  }
}

function sampleCleanupRun(): WorkspaceCleanupRun {
  return {
    id: 'run-1',
    trigger: 'hourly',
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_001_000,
    counts: { removed: 1, archived: 0, kept: 0, failed: 0 },
    freedBytes: 1024,
    rows: []
  }
}

function sampleSpaceAnalysis(): WorkspaceSpaceAnalysis {
  return {
    scannedAt: 1_700_000_000_000,
    totalSizeBytes: 4096,
    reclaimableBytes: 1024,
    worktreeCount: 1,
    scannedWorktreeCount: 1,
    unavailableWorktreeCount: 0,
    repos: [],
    worktrees: []
  }
}

it('handles workspace cleanup IPC, snapshots, orchestration DB lookup, broadcasts, and all abort paths without Electron', async () => {
  const fixture = await createBackendFixture('backend-cleanup-')
  const folderPath = join(fixture.dir, 'folder-repo')
  await mkdir(folderPath, { recursive: true })
  fixture.store.addRepo(makeRepo({ id: 'folder-1', path: folderPath, kind: 'folder' }))
  const getDbSpy = vi.spyOn(fixture.runtime, 'getExistingOrchestrationDb').mockReturnValue(null)
  const signal = new AbortController().signal
  const invoke = (
    channel: (typeof WORKSPACE_CLEANUP_IPC_CHANNELS)[number],
    args: unknown[] = [],
    senderId = 21,
    callSignal = signal
  ) => fixture.host.invoke({ channel, args, senderId }, callSignal)

  try {
    const result = await invoke('workspaceCleanup:scan', [
      { scanId: 'scan-1', includeAllWorkspaces: true }
    ])
    expect(result).toMatchObject({ candidates: expect.any(Array), errors: [] })
    expect(getDbSpy).toHaveBeenCalledTimes(1)
    expect(fixture.senderEvents).toContainEqual([
      21,
      'workspaceCleanup:scanProgress',
      expect.objectContaining({ scanId: 'scan-1' })
    ])
    await vi.waitFor(async () => {
      await expect(invoke('workspaceCleanup:getCachedScan')).resolves.toMatchObject({
        candidates: expect.any(Array)
      })
    })

    await invoke('workspaceCleanup:dismiss', [
      {
        dismissals: [
          {
            worktreeId: 'wt-1',
            dismissedAt: 1_700_000_000_000,
            fingerprint: 'fp-1',
            classifierVersion: WORKSPACE_CLEANUP_CLASSIFIER_VERSION
          }
        ]
      }
    ])
    expect(fixture.store.getUI().workspaceCleanup?.dismissals).toHaveProperty('wt-1')
    await invoke('workspaceCleanup:clearDismissals')
    expect(fixture.store.getUI().workspaceCleanup?.dismissals).toEqual({})

    await invoke('workspaceCleanup:beginRemovalSnapshotPruneBatch', [{ batchId: 'batch-1' }])
    await invoke('workspaceCleanup:recordRemovalSnapshotPrune', [
      { batchId: 'batch-1', worktreeId: 'wt-1' }
    ])
    await invoke('workspaceCleanup:finishRemovalSnapshotPruneBatch', [{ batchId: 'batch-1' }])

    const run = sampleCleanupRun()
    fixture.runtime.notifyWorkspaceCleanupRunFinished(run)
    expect(fixture.broadcastEvents).toEqual([[null, 'workspaceCleanup:runFinished', run]])

    // Explicit cancel, renderer-gone cleanup, RPC AbortSignal abort (missed cleanupSender), and dispose abort.
    const signals: AbortSignal[] = []
    const scanSpy = vi
      .spyOn(cleanupScan, 'scanWorkspaceCleanup')
      .mockImplementation((_store, _args, options) => {
        const s = options?.signal
        if (s) {
          signals.push(s)
        }
        return new Promise((_resolve, reject) => {
          s?.addEventListener('abort', () => reject(new WorkspaceCleanupScanCancelledError()), {
            once: true
          })
        })
      })
    try {
      const explicit = invoke('workspaceCleanup:scan', [{ scanId: 'cancel-me' }], 21)
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      await expect(invoke('workspaceCleanup:cancelScan', ['cancel-me'], 21)).resolves.toBe(true)
      await expect(explicit).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)
      await expect(invoke('workspaceCleanup:cancelScan', ['cancel-me'], 21)).resolves.toBe(false)

      const gone = invoke('workspaceCleanup:scan', [{ scanId: 'gone-me' }], 22)
      await vi.waitFor(() => expect(signals).toHaveLength(2))
      fixture.host.cleanupSender(22)
      await expect(gone).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)

      const rpcAbort = new AbortController()
      const abortedBySignal = invoke(
        'workspaceCleanup:scan',
        [{ scanId: 'rpc-abort' }],
        23,
        rpcAbort.signal
      )
      await vi.waitFor(() => expect(signals).toHaveLength(3))
      rpcAbort.abort()
      await expect(abortedBySignal).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)

      const onShutdown = invoke('workspaceCleanup:scan', [{ scanId: 'shutdown-me' }], 24)
      await vi.waitFor(() => expect(signals).toHaveLength(4))
      await fixture.dispose()
      await expect(onShutdown).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)
    } finally {
      scanSpy.mockRestore()
    }

    fixture.broadcastEvents.length = 0
    fixture.runtime.notifyWorkspaceCleanupRunFinished(run)
    expect(fixture.broadcastEvents).toEqual([])
    await expect(invoke('workspaceCleanup:getCachedScan')).rejects.toThrow('not registered')
  } finally {
    getDbSpy.mockRestore()
    await fixture.close()
  }
})

it('handles workspace Space analysis with shared join, progress, cancel, cached snapshot, and shutdown disposal without Electron', async () => {
  const fixture = await createBackendFixture('backend-space-')
  const signal = new AbortController().signal
  const invoke = (channel: (typeof WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS)[number], senderId = 31) =>
    fixture.host.invoke({ channel, args: [], senderId }, signal)

  let deferred = Promise.withResolvers<WorkspaceSpaceAnalysis>()
  let lastSignal: AbortSignal | undefined
  const analyzeSpy = vi
    .spyOn(spaceAnalysis, 'analyzeWorkspaceSpace')
    .mockImplementation(async (_store, options) => {
      lastSignal = options?.signal
      options?.onProgress?.({
        scanId: options.scanId ?? 's1',
        state: 'running',
        startedAt: 1,
        updatedAt: 1,
        totalRepoCount: 1,
        scannedRepoCount: 0,
        totalWorktreeCount: 1,
        scannedWorktreeCount: 0,
        currentRepoDisplayName: 'Repo',
        currentWorktreeDisplayName: null
      })
      return new Promise<WorkspaceSpaceAnalysis>((resolve, reject) => {
        options?.signal?.addEventListener(
          'abort',
          () => reject(new WorkspaceSpaceScanCancelledError()),
          { once: true }
        )
        void deferred.promise.then(resolve, reject)
      })
    })

  try {
    await expect(invoke('workspaceSpace:cancel')).resolves.toBe(false)
    const first = invoke('workspaceSpace:analyze', 31)
    const joined = invoke('workspaceSpace:analyze', 32)
    await vi.waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(1))
    const expected = sampleSpaceAnalysis()
    deferred.resolve(expected)
    await expect(Promise.all([first, joined])).resolves.toEqual([
      { ok: true, analysis: expected },
      { ok: true, analysis: expected }
    ])
    expect(fixture.senderEvents).toContainEqual([
      31,
      'workspaceSpace:progress',
      expect.objectContaining({ state: 'running', totalRepoCount: 1 })
    ])
    expect(fixture.senderEvents.some((entry) => Array.isArray(entry) && entry[0] === 32)).toBe(
      false
    )
    await vi.waitFor(async () => {
      await expect(invoke('workspaceSpace:getCachedAnalysis')).resolves.toEqual(expected)
    })

    deferred = Promise.withResolvers<WorkspaceSpaceAnalysis>()
    const cancelling = invoke('workspaceSpace:analyze', 31)
    await vi.waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(2))
    await expect(invoke('workspaceSpace:cancel', 32)).resolves.toBe(true)
    await expect(cancelling).resolves.toEqual({ ok: false, cancelled: true })
    expect(lastSignal?.aborted).toBe(true)

    deferred = Promise.withResolvers<WorkspaceSpaceAnalysis>()
    const onShutdown = invoke('workspaceSpace:analyze', 31)
    await vi.waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(3))
    await fixture.dispose()
    await expect(onShutdown).resolves.toEqual({ ok: false, cancelled: true })
    await expect(invoke('workspaceSpace:getCachedAnalysis')).rejects.toThrow('not registered')
  } finally {
    analyzeSpy.mockRestore()
    await fixture.close()
  }
})

it('rejects a pending first Space invoke when disposed before the lazy import settles', async () => {
  const fixture = await createBackendFixture('backend-space-dispose-race-')
  const analyzeSpy = vi.spyOn(spaceAnalysis, 'analyzeWorkspaceSpace')
  try {
    const pending = fixture.host.invoke(
      { channel: 'workspaceSpace:analyze', args: [], senderId: 33 },
      new AbortController().signal
    )
    const disposed = fixture.dispose()
    await expect(pending).rejects.toThrow('disposed')
    await disposed
    expect(analyzeSpy).not.toHaveBeenCalled()
  } finally {
    analyzeSpy.mockRestore()
    await fixture.close()
  }
})

it('scales with O(1) DB lookups, broadcasts, shared Space scans, and zero leaked senders at N=10 and 10N=100', async () => {
  // Default-on switch remains off so existing users incur zero extra backend work.
  expect(TOPO_DESKTOP_CORE_OWNER_IS_BACKEND).toBe(false)

  async function measure(count: number) {
    const fixture = await createBackendFixture(`backend-scale-${count}-`)
    const getDbSpy = vi.spyOn(fixture.runtime, 'getExistingOrchestrationDb').mockReturnValue(null)
    let spaceDeferred = Promise.withResolvers<WorkspaceSpaceAnalysis>()
    const analyzeSpy = vi
      .spyOn(spaceAnalysis, 'analyzeWorkspaceSpace')
      .mockImplementation(() => spaceDeferred.promise)
    try {
      for (let i = 0; i < count; i += 1) {
        const dir = join(fixture.dir, `repo-${i}`)
        await mkdir(dir, { recursive: true })
        fixture.store.addRepo(makeRepo({ id: `repo-${i}`, path: dir, kind: 'folder' }))
      }
      const signal = new AbortController().signal
      await fixture.host.invoke(
        {
          channel: 'workspaceCleanup:scan',
          args: [{ scanId: `scale-${count}`, includeAllWorkspaces: true }],
          senderId: 100
        },
        signal
      )
      const dbCallsPerScan = getDbSpy.mock.calls.length

      fixture.broadcastEvents.length = 0
      fixture.runtime.notifyWorkspaceCleanupRunFinished(sampleCleanupRun())
      const broadcastsPerRun = fixture.broadcastEvents.length

      const spaceCalls = Array.from({ length: count }, (_, idx) =>
        fixture.host.invoke(
          { channel: 'workspaceSpace:analyze', args: [], senderId: 1000 + idx },
          signal
        )
      )
      await vi.waitFor(() => expect(analyzeSpy).toHaveBeenCalledTimes(1))
      spaceDeferred.resolve(sampleSpaceAnalysis())
      await Promise.all(spaceCalls)
      const spaceExecutions = analyzeSpy.mock.calls.length

      fixture.host.cleanupSender(100)
      for (let idx = 0; idx < count; idx += 1) {
        fixture.host.cleanupSender(1000 + idx)
      }
      const leakedSenders = fixture.host.syntheticSenderCount()
      return { dbCallsPerScan, broadcastsPerRun, spaceExecutions, leakedSenders }
    } finally {
      analyzeSpy.mockRestore()
      getDbSpy.mockRestore()
      await fixture.close()
    }
  }

  const small = await measure(10)
  const large = await measure(100)
  expect(small).toEqual({
    dbCallsPerScan: 1,
    broadcastsPerRun: 1,
    spaceExecutions: 1,
    leakedSenders: 0
  })
  expect(large).toEqual({
    dbCallsPerScan: 1,
    broadcastsPerRun: 1,
    spaceExecutions: 1,
    leakedSenders: 0
  })
})
