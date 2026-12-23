// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  useHostProjectsCatalog,
  useMcpHostWorkspacesCatalog,
  useMcpHostWorkspacesLoading
} from './use-mcp-host-workspaces'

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
    useAppStore.getState().setRuntimeEnvironments([])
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

  it('retries only missing local catalogs once on mount, stays bounded on failure, and unlocks on manual retry', async () => {
    const store = useAppStore.getState()
    localRepos.mockResolvedValueOnce([])
    localFolders.mockRejectedValueOnce(new Error('initial folders failed'))
    await act(async () => {
      await store.fetchRepos({ runtimeEnvironmentId: null })
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })
    localRepos.mockClear()
    localFolders.mockClear()

    // Page entry retries the missing folder catalog once without looping if it fails again.
    localFolders.mockRejectedValueOnce(new Error('folders still failing'))
    const { result } = renderHook(() => useMcpHostWorkspacesCatalog({ kind: 'local' }))
    expect(result.current.canRetry).toBe(false)
    await waitFor(() => {
      expect(localFolders).toHaveBeenCalledTimes(1)
      expect(result.current.retrying).toBe(false)
    })
    expect(localRepos).not.toHaveBeenCalled()
    expect(result.current.loading).toBe(true)
    expect(result.current.canRetry).toBe(true)

    // Manual retry fetches only the still-missing folder catalog and unlocks once it answers.
    localFolders.mockResolvedValueOnce([])
    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.retrying).toBe(false)
    })
    expect(localRepos).not.toHaveBeenCalled()
    expect(localFolders).toHaveBeenCalledTimes(2)
    expect(result.current.canRetry).toBe(false)
  })

  it('recovers a remote host on mount and drops catalog identities when the host is removed or re-paired', async () => {
    const store = useAppStore.getState()
    const remoteHostId = toRuntimeExecutionHostId(ENVIRONMENT_ID)
    store.setRuntimeEnvironments([
      publicRuntimeEnvironment({ id: ENVIRONMENT_ID, pairingRevision: 1 })
    ])
    store.setRuntimeEnvironmentStatus(ENVIRONMENT_ID, verifiedStatus('rt-1', 1))

    // Seed local catalogs so we also prove removal only prunes the retired host.
    localRepos.mockResolvedValueOnce([])
    localFolders.mockResolvedValueOnce([])
    await act(async () => {
      await store.fetchRepos({ runtimeEnvironmentId: null })
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })

    // Initial remote reads fail before the user opens the server page.
    callRuntimeRpcMock.mockRejectedValue(new Error('offline during startup'))
    await act(async () => {
      await store.fetchRuntimeEnvironmentRepos(ENVIRONMENT_ID)
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: ENVIRONMENT_ID })
    })
    callRuntimeRpcMock.mockReset()

    answerRemoteLists()
    const { result } = renderHook(() => useMcpHostWorkspacesCatalog(REMOTE))
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.retrying).toBe(false)
    })
    expect(useAppStore.getState().repoCatalogByHost[remoteHostId]).toBeDefined()
    expect(useAppStore.getState().folderWorkspaceCatalogByHost[remoteHostId]).toBeDefined()

    // Re-pairing the same id to a different machine retires the old catalog identities and re-fetches once.
    answerRemoteLists()
    act(() => {
      useAppStore
        .getState()
        .setRuntimeEnvironments([
          publicRuntimeEnvironment({ id: ENVIRONMENT_ID, pairingRevision: 2 })
        ])
    })
    await waitFor(() => {
      expect(useAppStore.getState().repoCatalogByHost[remoteHostId]?.identity.pairingRevision).toBe(
        2
      )
      expect(
        useAppStore.getState().folderWorkspaceCatalogByHost[remoteHostId]?.identity.pairingRevision
      ).toBe(2)
      expect(result.current.loading).toBe(false)
      expect(result.current.retrying).toBe(false)
    })

    // Removing the host clears both host-keyed catalog entries, locks the toggle, and stops retries.
    callRuntimeRpcMock.mockClear()
    act(() => {
      useAppStore.getState().setRuntimeEnvironments([])
    })
    expect(useAppStore.getState().repoCatalogByHost[remoteHostId]).toBeUndefined()
    expect(useAppStore.getState().folderWorkspaceCatalogByHost[remoteHostId]).toBeUndefined()
    expect(useAppStore.getState().repoCatalogByHost[LOCAL_EXECUTION_HOST_ID]).toBeDefined()
    expect(
      useAppStore.getState().folderWorkspaceCatalogByHost[LOCAL_EXECUTION_HOST_ID]
    ).toBeDefined()
    expect(result.current.loading).toBe(true)
    expect(result.current.canRetry).toBe(false)

    act(() => {
      result.current.retry()
    })
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
  })

  it('joins a connecting read, so a failed second read cannot cost it its projects', async () => {
    useAppStore.getState().setRuntimeEnvironmentStatus(ENVIRONMENT_ID, verifiedStatus('rt-1', 1))
    const connecting = Promise.withResolvers<unknown>()
    const repoReads = [connecting.promise, Promise.reject(new Error('second read failed'))]
    repoReads[1].catch(() => {})
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'repo.list') {
        return repoReads.shift()
      }
      throw new Error(`unexpected method: ${method}`)
    })
    let discovered: string[] | null = null
    const connect = useAppStore
      .getState()
      .fetchRuntimeEnvironmentRepos(ENVIRONMENT_ID, async (repos) => {
        discovered = repos.map((repo) => repo.id)
      })

    const { result } = renderHook(() => useHostProjectsCatalog(REMOTE))
    await act(async () => {
      connecting.resolve({
        repos: [
          {
            id: 'storefront',
            path: '/srv/storefront',
            displayName: 'storefront',
            badgeColor: '',
            addedAt: 1
          }
        ]
      })
      await connect
    })

    expect(discovered).toEqual(['storefront'])
    expect(result.current.loading).toBe(false)
  })
})
