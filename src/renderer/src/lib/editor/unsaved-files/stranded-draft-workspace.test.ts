import { afterEach, expect, it } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import {
  claimHostCatalogFence,
  withHostCatalogIdentity
} from '@/store/host-catalog/host-catalog-fence'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isServerOff,
  serverDraftWaitsFor,
  strandedDraftWorkspace
} from './stranded-draft-workspace'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
})

const serverListsProjects = () =>
  useAppStore.setState(({ repoCatalogByHost }) => ({
    repoCatalogByHost: withHostCatalogIdentity(
      repoCatalogByHost,
      'runtime:server',
      claimHostCatalogFence(useAppStore.getState, 'repos', {
        kind: 'environment',
        environmentId: 'server'
      })
    )
  }))
const placeOfMovedText = () => strandedDraftWorkspace(useAppStore.getState(), 'moved::/moved', {})

it('opens the text of a missing project elsewhere only after the paired servers listed theirs', () => {
  // At startup, before the list of paired servers is read.
  useAppStore.setState({ startupLocalProjectsRead: true, activeWorktreeId: 'here::/main' })
  expect(placeOfMovedText()).toBe('wait')

  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', false)]])
  })
  serverListsProjects()
  advanceRuntimeEnvironmentConnectionGeneration('server')
  // That list is from before the server connected again.
  expect(placeOfMovedText()).toBe('wait')

  serverListsProjects()
  expect(placeOfMovedText()).toBe('active')
})

it('counts a WSL host nobody will connect as off while WSL hosts are turned off', () => {
  const switchWslHosts = (experimentalWslHosts: boolean) =>
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home'), experimentalWslHosts }
    })
  const status = (state: WslHostStatus['state']) =>
    useAppStore.setState({
      wslHostStatuses: {
        server: { environmentId: 'server', distro: 'Ubuntu', state, detail: null }
      }
    })
  const off = () => isServerOff(useAppStore.getState(), 'server')
  useAppStore.setState({
    runtimeEnvironments: [
      {
        ...runtimeEnvironment('server', 'r1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      }
    ]
  })

  switchWslHosts(true)
  expect(off()).toBe(false)
  switchWslHosts(false)
  expect(off()).toBe(true)
  status('closed')
  expect(off()).toBe(true)
  status('connecting')
  expect(off()).toBe(false)
})

it('routes a stranded SSH-B draft to SSH-B or waits instead of falling back to the active SSH-A twin', () => {
  const worktreeId = 'twin::/srv/project'
  const sshA: ExecutionHostId = 'ssh:ssh-a'
  const sshB: ExecutionHostId = 'ssh:ssh-b'
  const connected = (targetId: string): SshConnectionState => ({
    targetId,
    status: 'connected',
    error: null,
    reconnectAttempt: 0,
    connectionGeneration: 1
  })
  const baseRepo = (executionHostId: ExecutionHostId, connectionId: string) => ({
    id: 'twin',
    path: '/srv/project',
    displayName: 'twin',
    badgeColor: '#3b82f6',
    addedAt: 1,
    executionHostId,
    connectionId
  })

  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: sshA,
    repos: [baseRepo(sshA, 'ssh-a'), baseRepo(sshB, 'ssh-b')],
    worktreesByRepo: {
      twin: [
        makeWorktree({ id: worktreeId, repoId: 'twin', path: '/srv/project', hostId: sshA }),
        makeWorktree({ id: worktreeId, repoId: 'twin', path: '/srv/project', hostId: sshB })
      ]
    },
    sshConnectionStates: new Map([['ssh-a', connected('ssh-a')]])
  })

  const sshBDraft = { runtimeEnvironmentId: undefined, executionHostId: sshB }

  // SSH-B is disconnected: must wait rather than opening on active SSH-A.
  expect(strandedDraftWorkspace(useAppStore.getState(), worktreeId, sshBDraft)).toBe('wait')

  // SSH-B connects and is owned by this window: must route to SSH-B (never SSH-A).
  useAppStore.setState({
    sshConnectionStates: new Map([
      ['ssh-a', connected('ssh-a')],
      ['ssh-b', connected('ssh-b')]
    ])
  })
  expect(strandedDraftWorkspace(useAppStore.getState(), worktreeId, sshBDraft)).toEqual({
    worktreeId,
    executionHostId: sshB
  })

  // Another window owns the SSH-B copy: must wait rather than falling back to SSH-A.
  setWindowOwnershipSnapshot(
    { claims: [], ownerByWorkspace: { [workspaceIdentityOf(sshB, worktreeId)]: 'win-2' } },
    { hydrated: true }
  )
  expect(strandedDraftWorkspace(useAppStore.getState(), worktreeId, sshBDraft)).toBe('wait')
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })

  // Even when a disconnected paired server also lists the twin and is active, an SSH-B draft does not wait for that server.
  useAppStore.setState(({ repos, worktreesByRepo }) => ({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'runtime:server',
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    repos: [
      ...repos,
      {
        id: 'twin',
        path: '/srv/project',
        displayName: 'twin',
        badgeColor: '#3b82f6',
        addedAt: 1,
        executionHostId: 'runtime:server'
      }
    ],
    worktreesByRepo: {
      twin: [
        ...(worktreesByRepo.twin ?? []),
        makeWorktree({
          id: worktreeId,
          repoId: 'twin',
          path: '/srv/project',
          hostId: 'runtime:server'
        })
      ]
    }
  }))
  expect(serverDraftWaitsFor(useAppStore.getState(), worktreeId, sshBDraft)).toBeNull()
  expect(
    serverDraftWaitsFor(useAppStore.getState(), worktreeId, { runtimeEnvironmentId: 'server' })
  ).toBe('server')

  // When SSH-B is disconnected and its copy is not listed yet, must still wait rather than falling back to active SSH-A.
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: sshA,
    repos: [baseRepo(sshA, 'ssh-a')],
    worktreesByRepo: {
      twin: [makeWorktree({ id: worktreeId, repoId: 'twin', path: '/srv/project', hostId: sshA })]
    },
    sshConnectionStates: new Map([['ssh-a', connected('ssh-a')]])
  })
  expect(strandedDraftWorkspace(useAppStore.getState(), worktreeId, sshBDraft)).toBe('wait')
})
