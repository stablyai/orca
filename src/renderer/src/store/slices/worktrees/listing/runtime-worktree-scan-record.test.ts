// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import { registerRuntimeClientIpcBridge } from '../../../../hooks/ipc-events/runtime-events/runtime-client-ipc-bridge'
import { useAppStore } from '../../..'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { clearRuntimeWorktreeScanStream } from './runtime-worktree-scan-record'

const { callRuntimeRpcMock, subscribeClientEventsMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  subscribeClientEventsMock: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/runtime/rpc/subscriptions/runtime-client-events', () => ({
  subscribeRuntimeClientEvents: (...args: unknown[]) => subscribeClientEventsMock(...args)
}))

type CapturedStream = {
  onEvent: (event: RuntimeClientEvent) => void
  onReady?: () => void
  onClose?: () => void
}

function makeDetected(repoId: string, name: string): DetectedWorktree {
  const path = `/remote/${repoId}/${name}`
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: `head-${name}`,
    branch: `refs/heads/${name}`,
    isBare: false,
    isMainWorktree: name === 'main',
    displayName: name,
    displayNameMode: 'automatic',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    ownership: 'orca-managed',
    selectedCheckout: name === 'main',
    visible: true
  }
}

function setupPairedHost(repoIds: string[]): {
  envId: string
  hostId: `runtime:${string}`
  streams: CapturedStream[]
  cleanup: () => void
} {
  const envId = 'env-scan-once'
  const hostId = `runtime:${envId}` as const
  const streams: CapturedStream[] = []
  subscribeClientEventsMock.mockImplementation(
    (
      _envId: string,
      onEvent: (event: RuntimeClientEvent) => void,
      _onError: unknown,
      _onReplay: unknown,
      options?: { onReady?: () => void; onClose?: () => void }
    ) => {
      streams.push({ onEvent, onReady: options?.onReady, onClose: options?.onClose })
      return Promise.resolve({ unsubscribe: vi.fn() })
    }
  )
  const prevApi = window.api
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the IPC hooks registerRuntimeClientIpcBridge touches.
  window.api = {
    runtimeEnvironments: { list: vi.fn(async () => []) }
  } as unknown as Window['api']

  useAppStore.setState({
    repos: repoIds.map((id) => ({
      id,
      path: `/remote/${id}/main`,
      displayName: id,
      badgeColor: '#000',
      addedAt: 0,
      executionHostId: hostId
    })),
    runtimeEnvironments: [
      {
        id: envId,
        name: 'Remote',
        endpoints: [],
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: 1,
        runtimeId: 'rt-1',
        preferredEndpointId: 'ep-1',
        source: 'manual'
      }
    ],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    removedRuntimeEnvironmentIds: new Set(),
    fetchHostWorkspaceStatuses: vi.fn(async () => undefined)
  })
  useAppStore.getState().setRuntimeEnvironmentStatus(envId, {
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: Date.now()
  })

  const unsubs: (() => void)[] = []
  const worktreeRuntime = {
    worktreeChangeRefreshQueue: { enqueue: vi.fn(), dispose: vi.fn() },
    activateNotifiedWorktree: vi.fn(async () => undefined)
  }
  const unsubStore = registerRuntimeClientIpcBridge(unsubs, worktreeRuntime)
  return {
    envId,
    hostId,
    streams,
    cleanup: () => {
      unsubStore()
      for (const unsub of unsubs) {
        unsub()
      }
      clearRuntimeWorktreeScanStream()
      window.api = prevApi
    }
  }
}

describe('shared paired-host worktree scans', () => {
  const originalState = useAppStore.getState()

  afterEach(() => {
    vi.restoreAllMocks()
    callRuntimeRpcMock.mockReset()
    subscribeClientEventsMock.mockReset()
    clearRuntimeWorktreeScanStream()
    useAppStore.setState(originalState, true)
  })

  it('does not share a scan sent before ready and shares one sent after ready', async () => {
    const { hostId, streams, cleanup } = setupPairedHost(['repo-a'])
    try {
      const row = makeDetected('repo-a', 'main')
      callRuntimeRpcMock.mockResolvedValue({
        repoId: 'repo-a',
        authoritative: true,
        source: 'git',
        worktrees: [row]
      })

      // Before ready: start pass and connect pass both scan.
      await useAppStore.getState().fetchAllWorktrees({
        visibilityOwnerHostId: hostId,
        hydrationPurge: 'defer',
        shareRuntimeScans: true
      })
      await useAppStore.getState().fetchWorktrees('repo-a', {
        executionHostId: hostId,
        suppressRemoteLineageRefresh: true,
        shareRuntimeScan: true
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

      // After ready: connect pass scans once, start pass reuses it as clean-up evidence.
      streams[0]!.onReady?.()
      await useAppStore.getState().fetchWorktrees('repo-a', {
        executionHostId: hostId,
        suppressRemoteLineageRefresh: true,
        shareRuntimeScan: true
      })
      const startResults = await useAppStore.getState().fetchAllWorktrees({
        visibilityOwnerHostId: hostId,
        hydrationPurge: 'defer',
        shareRuntimeScans: true
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(3)
      expect(startResults).toHaveLength(1)
      expect(startResults[0]!.refresh?.result.authoritative).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('forces a new scan for a project after worktreesChanged between the two passes', async () => {
    const { hostId, streams, cleanup } = setupPairedHost(['repo-a', 'repo-b'])
    try {
      const mainA = makeDetected('repo-a', 'main')
      const addedA = makeDetected('repo-a', 'added')
      const mainB = makeDetected('repo-b', 'main')
      let repoACalls = 0
      let repoBCalls = 0
      callRuntimeRpcMock.mockImplementation(
        (_target: unknown, _method: string, params: { repo: string }) => {
          if (params.repo === 'repo-a') {
            repoACalls += 1
            return Promise.resolve({
              repoId: 'repo-a',
              authoritative: true,
              source: 'git',
              worktrees: repoACalls === 1 ? [mainA] : [mainA, addedA]
            })
          }
          repoBCalls += 1
          return Promise.resolve({
            repoId: 'repo-b',
            authoritative: true,
            source: 'git',
            worktrees: [mainB]
          })
        }
      )

      streams[0]!.onReady?.()
      await useAppStore.getState().fetchAllWorktrees({
        visibilityOwnerHostId: hostId,
        hydrationPurge: 'defer',
        shareRuntimeScans: true
      })
      expect(repoACalls).toBe(1)
      expect(repoBCalls).toBe(1)

      // Only repo-a changes on the server between the two passes.
      streams[0]!.onEvent({ type: 'worktreesChanged', repoId: 'repo-a' })

      await useAppStore.getState().fetchWorktrees('repo-a', {
        executionHostId: hostId,
        suppressRemoteLineageRefresh: true,
        shareRuntimeScan: true
      })
      await useAppStore.getState().fetchWorktrees('repo-b', {
        executionHostId: hostId,
        suppressRemoteLineageRefresh: true,
        shareRuntimeScan: true
      })
      expect(repoACalls).toBe(2)
      expect(repoBCalls).toBe(1)
      expect(selectWorktreesByRepo(useAppStore.getState())['repo-a']?.map((w) => w.id)).toEqual([
        mainA.id,
        addedA.id
      ])
    } finally {
      cleanup()
    }
  })
})
