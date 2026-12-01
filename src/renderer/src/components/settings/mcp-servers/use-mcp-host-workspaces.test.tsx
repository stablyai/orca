// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import { McpServerWorkspacesGroup } from './McpServerWorkspacesGroup'
import { useMcpHostWorkspaces, useMcpHostWorkspacesLoading } from './use-mcp-host-workspaces'

const { callRuntimeRpcMock, setMcpServerWorkspacesMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  setMcpServerWorkspacesMock: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  setMcpServerWorkspaces: (...args: unknown[]) => setMcpServerWorkspacesMock(...args)
}))

vi.mock('./mcp-server-change-toast', () => ({
  showMcpServerChangeToast: vi.fn()
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SERVER: McpServerView = {
  id: 'srv-1',
  name: 'Linear',
  detail: 'https://mcp.linear.app',
  transport: 'http',
  remote: false,
  agentsOff: [],
  workspaces: { later: true, on: [], off: [] },
  sharedProcess: false
}

function Harness({ target }: { target: RuntimeClientTarget }): React.JSX.Element {
  const workspaces = useMcpHostWorkspaces(target)
  const loading = useMcpHostWorkspacesLoading(target)
  return (
    <McpServerWorkspacesGroup
      target={target}
      server={SERVER}
      workspaces={workspaces}
      loading={loading}
    />
  )
}

function getLaterCheckbox(): HTMLButtonElement {
  const checkbox = screen.getByRole('checkbox', { name: 'Workspaces added later' })
  if (!(checkbox instanceof HTMLButtonElement)) {
    throw new Error('Expected Workspaces added later checkbox to be a button element')
  }
  return checkbox
}

function makeVerifiedRemoteStatus(
  environmentId: string,
  runtimeId: string,
  sequence: number
): RuntimeEnvironmentStatus {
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
      environmentId,
      pairingRevision: 1,
      sequence,
      checkedAt: sequence,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

describe('useMcpHostWorkspacesLoading and McpServerWorkspacesGroup', () => {
  const localReposList = vi.fn<() => Promise<Repo[]>>()
  const localFoldersList = vi.fn<() => Promise<FolderWorkspace[]>>()

  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    setMcpServerWorkspacesMock.mockReset()
    setMcpServerWorkspacesMock.mockImplementation(
      async (_target: RuntimeClientTarget, _id: string, next: McpServerView['workspaces']) => ({
        ...SERVER,
        workspaces: next
      })
    )
    localReposList.mockReset()
    localFoldersList.mockReset()
    clearRuntimeEnvironmentConnectionGenerations()
    useAppStore.getState().retainRuntimeEnvironmentStatuses([])
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        repos: { list: localReposList },
        folderWorkspaces: { list: localFoldersList },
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
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps "Workspaces added later" disabled until both local repo and folder catalogs resolve, then preserves all existing workspaces', async () => {
    const repoDeferred = deferred<Repo[]>()
    const folderDeferred = deferred<FolderWorkspace[]>()
    localReposList.mockReturnValueOnce(repoDeferred.promise)

    const target: RuntimeClientTarget = { kind: 'local' }
    render(<Harness target={target} />)
    expect(getLaterCheckbox().disabled).toBe(true)

    // Starting the fetch bumps reposFetchGeneration before I/O settles; toggle must stay disabled.
    let repoFetch!: Promise<void>
    act(() => {
      repoFetch = useAppStore.getState().fetchReposForAllHosts({ remoteHosts: 'skip' })
    })
    expect(useAppStore.getState().reposFetchGeneration).toBeGreaterThan(0)
    expect(getLaterCheckbox().disabled).toBe(true)
    fireEvent.click(getLaterCheckbox())
    expect(setMcpServerWorkspacesMock).not.toHaveBeenCalled()

    // Even after repos resolve, folder workspaces have not resolved yet; toggle must stay disabled.
    const localRepo: Repo = { ...TEST_REPO, id: 'repo-1', displayName: 'Orca' }
    await act(async () => {
      repoDeferred.resolve([localRepo])
      await repoFetch
    })
    expect(getLaterCheckbox().disabled).toBe(true)

    // A failed folder catalog load must not unlock the toggle.
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    localFoldersList.mockRejectedValueOnce(new Error('folder rpc failed'))
    await act(async () => {
      await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })
    consoleErrorSpy.mockRestore()
    expect(getLaterCheckbox().disabled).toBe(true)

    // Once folder workspaces also resolve, the toggle unlocks and preserves both repo and folder keys.
    localFoldersList.mockReturnValueOnce(folderDeferred.promise)
    const folderFetch = useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    expect(getLaterCheckbox().disabled).toBe(true)

    const localFolder = makeFolderWorkspace({
      id: 'folder-1',
      name: 'Notes',
      folderPath: '/tmp/notes'
    })
    await act(async () => {
      folderDeferred.resolve([localFolder])
      await folderFetch
    })
    expect(getLaterCheckbox().disabled).toBe(false)

    await act(async () => {
      fireEvent.click(getLaterCheckbox())
    })
    expect(setMcpServerWorkspacesMock).toHaveBeenCalledWith(
      target,
      SERVER.id,
      { later: false, on: ['repo-1', 'folder:folder-1'], off: [] },
      SERVER.workspaces
    )
  })

  it('enables "Workspaces added later" on a genuinely empty local host once both catalogs resolve empty, and keeps it disabled after failed fetches', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    localReposList.mockRejectedValueOnce(new Error('repos failed'))
    localFoldersList.mockRejectedValueOnce(new Error('folders failed'))

    render(<Harness target={{ kind: 'local' }} />)
    await act(async () => {
      await useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })
      await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })
    consoleErrorSpy.mockRestore()
    // Failed loads must never unlock the toggle, even if workspaceSessionReady is true.
    await act(async () => {
      useAppStore.setState({ workspaceSessionReady: true })
    })
    expect(getLaterCheckbox().disabled).toBe(true)

    localReposList.mockResolvedValueOnce([])
    localFoldersList.mockResolvedValueOnce([])
    await act(async () => {
      await useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })
      await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    })
    expect(getLaterCheckbox().disabled).toBe(false)
  })

  it('locks out remote hosts until both remote repo and folder catalogs resolve for the current connection, even when verification is verified', async () => {
    const environmentId = 'env-remote'
    const target: RuntimeClientTarget = { kind: 'environment', environmentId }
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        environmentId,
        makeVerifiedRemoteStatus(environmentId, 'rt-1', 1)
      )

    render(<Harness target={target} />)
    // Verified remote host with neither catalog loaded yet must keep toggle disabled.
    expect(getLaterCheckbox().disabled).toBe(true)

    // Folder catalog alone is not enough when repo catalog has not resolved yet.
    callRuntimeRpcMock.mockResolvedValueOnce({ folderWorkspaces: [] })
    await act(async () => {
      await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId })
    })
    expect(getLaterCheckbox().disabled).toBe(true)

    // Once remote repo catalog also resolves (even with 0 repos), toggle enables.
    callRuntimeRpcMock.mockImplementation(async (_t: unknown, method: string) => {
      if (method === 'repo.list') {
        return { repos: [] }
      }
      throw new Error(`unexpected method: ${method}`)
    })
    await act(async () => {
      await useAppStore.getState().fetchRuntimeEnvironmentRepos(environmentId)
    })
    expect(getLaterCheckbox().disabled).toBe(false)

    // A remote runtime restart/reconnect invalidates prior catalog identity until both catalogs reload.
    await act(async () => {
      useAppStore
        .getState()
        .setRuntimeEnvironmentStatus(
          environmentId,
          makeVerifiedRemoteStatus(environmentId, 'rt-2', 2),
          { suppressDisconnectToast: true }
        )
    })
    expect(getLaterCheckbox().disabled).toBe(true)

    callRuntimeRpcMock.mockImplementation(async (_t: unknown, method: string) => {
      if (method === 'repo.list') {
        return { repos: [] }
      }
      if (method === 'folderWorkspace.list') {
        return { folderWorkspaces: [] }
      }
      throw new Error(`unexpected method: ${method}`)
    })
    await act(async () => {
      await useAppStore.getState().fetchRuntimeEnvironmentRepos(environmentId)
      await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId })
    })
    expect(getLaterCheckbox().disabled).toBe(false)
  })
})
