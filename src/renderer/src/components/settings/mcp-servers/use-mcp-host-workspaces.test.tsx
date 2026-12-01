// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useMcpHostWorkspacesLoading } from './use-mcp-host-workspaces'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const ENVIRONMENT_ID = 'env-remote'
const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: ENVIRONMENT_ID }

function verifiedStatus(runtimeId: string, sequence: number): RuntimeEnvironmentStatus {
  const status = {
    runtimeId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    status,
    checkedAt: sequence,
    snapshot: {
      environmentId: ENVIRONMENT_ID,
      pairingRevision: 1,
      sequence,
      checkedAt: sequence,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function answerRemoteLists(): void {
  callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
    if (method === 'repo.list') {
      return { repos: [] }
    }
    if (method === 'folderWorkspace.list') {
      return { folderWorkspaces: [] }
    }
    throw new Error(`unexpected method: ${method}`)
  })
}

describe('useMcpHostWorkspacesLoading', () => {
  const localRepos = vi.fn()
  const localFolders = vi.fn()

  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    localRepos.mockReset()
    localFolders.mockReset()
    clearRuntimeEnvironmentConnectionGenerations()
    useAppStore.getState().retainRuntimeEnvironmentStatuses([])
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        repos: { list: localRepos },
        folderWorkspaces: { list: localFolders },
        runtimeEnvironments: { list: vi.fn().mockResolvedValue([]) }
      }
    })
    useAppStore.setState({
      repos: [],
      projects: [],
      projectHostSetups: [],
      projectGroups: [],
      folderWorkspaces: [],
      repoCatalogByHost: {},
      folderWorkspaceCatalogByHost: {},
      reposFetchGeneration: 0,
      workspaceSessionReady: false,
      removedRuntimeEnvironmentIds: new Set(),
      runtimeEnvironments: [],
      sshStateByEnvironment: new Map()
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('stays loading on this device until the repo and the folder list have both answered', async () => {
    const { result } = renderHook(() => useMcpHostWorkspacesLoading({ kind: 'local' }))
    const store = useAppStore.getState()

    localRepos.mockRejectedValueOnce(new Error('repos failed'))
    localFolders.mockRejectedValueOnce(new Error('folders failed'))
    await act(async () => {
      await store.fetchRepos({ runtimeEnvironmentId: null })
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
      useAppStore.setState({ workspaceSessionReady: true })
    })
    expect(result.current).toBe(true)

    localRepos.mockResolvedValueOnce([])
    await act(async () => {
      await store.fetchReposForAllHosts({ remoteHosts: 'skip' })
    })
    expect(result.current).toBe(true)

    localFolders.mockResolvedValueOnce([])
    await act(async () => {
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })
    expect(result.current).toBe(false)
  })

  it('stays loading on a verified server until both lists answer, then holds through a restart', async () => {
    const store = useAppStore.getState()
    store.setRuntimeEnvironmentStatus(ENVIRONMENT_ID, verifiedStatus('rt-1', 1))
    const { result } = renderHook(() => useMcpHostWorkspacesLoading(REMOTE))
    expect(result.current).toBe(true)

    answerRemoteLists()
    await act(async () => {
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: ENVIRONMENT_ID })
    })
    expect(result.current).toBe(true)
    await act(async () => {
      await store.fetchRuntimeEnvironmentRepos(ENVIRONMENT_ID)
    })
    expect(result.current).toBe(false)

    // A restart fences the old lists for catalog writes, and the refetch after it can fail.
    callRuntimeRpcMock.mockRejectedValue(new Error('server still starting'))
    await act(async () => {
      store.setRuntimeEnvironmentStatus(ENVIRONMENT_ID, verifiedStatus('rt-2', 2), {
        suppressDisconnectToast: true
      })
      await store.fetchRuntimeEnvironmentRepos(ENVIRONMENT_ID)
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: ENVIRONMENT_ID })
    })
    expect(result.current).toBe(false)

    act(() => {
      useAppStore.setState({ removedRuntimeEnvironmentIds: new Set([ENVIRONMENT_ID]) })
    })
    expect(result.current).toBe(true)
  })
})
