// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { hasHostSessionMirrorHydrated } from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type * as LazyWithRetry from './startup/lazy-with-retry'
import { ActiveWorkspaceSyncGate } from './ActiveWorkspaceSyncGate'

type Receive = (response: RuntimeRpcResponse<unknown>) => void
const streams: Receive[] = []
vi.mock(
  '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh',
  async (actual) => ({
    ...(await actual<object>()),
    subscribeRuntimeEnvironment: async (
      { method }: { method: string },
      { onResponse }: { onResponse: Receive }
    ) => {
      if (method === 'session.tabs.subscribeAll') {
        streams.push(onResponse)
      }
      return { unsubscribe() {} }
    }
  })
)
vi.mock('@/runtime/web-session-tabs-sync/inventory/load-initial', () => ({
  loadInitialWebSessionTabs() {}
}))
vi.mock('@/store/github/refresh/use-remote-host-pr-auto-refresh-cadence', () => ({
  useRemoteHostPRAutoRefreshCadence() {}
}))

let failures = 0
vi.mock('./startup/lazy-with-retry', async (original) => {
  const lib = await original<typeof LazyWithRetry>()
  return {
    ...lib,
    loadChunkWithRetry: (factory: () => Promise<unknown>, options?: { reloadKey?: string }) => {
      if (options?.reloadKey !== 'session-launch-recheck' || failures >= 3) {
        return lib.loadChunkWithRetry(factory, options)
      }
      return lib.loadChunkWithRetry(
        async () => {
          failures++
          throw new TypeError('Failed to fetch dynamically imported module')
        },
        { ...options, canRecover: () => false }
      )
    }
  }
})

const host = {
  id: 'paired',
  name: 'paired',
  runtimeId: 'remote',
  createdAt: 1,
  updatedAt: 1,
  endpoints: [],
  preferredEndpointId: 'direct',
  lastUsedAt: null
}

function connect(): void {
  const connectionGeneration = advanceRuntimeEnvironmentConnectionGeneration(host.id)
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        host.id,
        {
          connectionGeneration,
          checkedAt: 1,
          status: {
            runtimeId: host.runtimeId,
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 0,
            liveLeafCount: 0
          }
        }
      ]
    ])
  })
}

function inventory(stream: Receive): void {
  stream({
    ok: true,
    id: 'session.tabs.subscribeAll',
    result: { type: 'snapshots', authoritative: true, snapshots: [] },
    _meta: { runtimeId: host.runtimeId }
  })
}

afterEach(() => {
  cleanup()
  replaceRuntimeEnvironmentRevisions([])
  vi.restoreAllMocks()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('a paired mirror still hydrates on reconnect after all launch chunk attempts failed', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  replaceRuntimeEnvironmentRevisions([host])
  useAppStore.setState({
    reportVisibleGitHubPRRefreshCandidates: async () => {},
    workspaceSessionReady: true,
    runtimeEnvironments: [host],
    restoredRuntimeHostIdByWorkspaceSessionKey: { restored: 'runtime:paired' }
  })
  connect()
  render(<ActiveWorkspaceSyncGate />)
  await act(async () => {
    inventory(streams[0]!)
    await vi.advanceTimersByTimeAsync(800)
  })
  expect(failures).toBe(3)
  expect(hasHostSessionMirrorHydrated(host.id, 'repo::/worktree')).toBe(true)

  act(connect)
  expect(hasHostSessionMirrorHydrated(host.id, 'repo::/worktree')).toBe(false)
  await act(async () => {
    inventory(streams[1]!)
    await vi.dynamicImportSettled()
  })
  expect(hasHostSessionMirrorHydrated(host.id, 'repo::/worktree')).toBe(true)
})
