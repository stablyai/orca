import { afterEach, beforeEach, expect, it } from 'vitest'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { makeRepo, makeWorktree } from '../worktree-jump/worktree-jump-palette-test-fixtures'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  buildCmdJQuickActionContext,
  getCurrentWorkspaceActionAvailability,
  resolveActiveProjectClaim
} from './quick-action-context'

const repo = makeRepo()
const worktreeId = `${repo.id}::${repo.path}`
const pairedRepo = { ...repo, executionHostId: 'runtime:paired' as const, connectionId: 'target' }
const pairedStatuses = new Map([
  ['paired', { checkedAt: 1, status: createCompatibleRuntimeStatusResponse().result }]
])
const initialState = useAppStore.getInitialState()

beforeEach(() => {
  useAppStore.setState({ runtimeStatusByEnvironmentId: pairedStatuses })
})

afterEach(() => {
  useAppStore.setState({ runtimeStatusByEnvironmentId: initialState.runtimeStatusByEnvironmentId })
})

function sshState(targetId: string, status: SshConnectionStatus) {
  return { targetId, status, error: null, reconnectAttempt: 0 }
}

function pairedSshState(status: SshConnectionStatus): AppState['sshStateByEnvironment'] {
  return new Map([
    [
      'paired',
      {
        connectionStates: new Map([['target', sshState('target', status)]]),
        targetLabels: new Map(),
        targetGenerations: new Map(),
        removedTargetLabels: new Map(),
        targetsHydrated: true
      }
    ]
  ])
}

function buildQuickActionContext(overrides: Partial<AppState>) {
  const noop = () => {}
  const noopAsync = async () => {}
  return buildCmdJQuickActionContext({
    state: { ...initialState, activeWorktreeId: worktreeId, ...overrides },
    activeGroupSnapshot: null,
    openNewBrowserTab: noopAsync,
    openBrowserUrl: noopAsync,
    openNewMarkdownFile: noopAsync,
    openNewTerminalTab: noopAsync,
    openCreateWorkspace: noop,
    deleteActiveWorkspace: noop,
    openAddQuickCommand: noop
  })
}

function readQuickActionSshStatus(overrides: Partial<AppState>) {
  return buildQuickActionContext(overrides).sshStatus
}

it('offers Delete Worktree only for a workspace with a Git worktree record', () => {
  const state = {
    activeView: 'terminal' as const,
    repos: [repo],
    worktreesByRepo: { [repo.id]: [makeWorktree(worktreeId, 'Git workspace')] }
  }
  expect(
    [worktreeId, folderWorkspaceKey('folder-1')].map(
      (activeWorktreeId) =>
        getCurrentWorkspaceActionAvailability(
          buildQuickActionContext({ ...state, activeWorktreeId })
        ).available
    )
  ).toEqual([true, false])
})

it('reads a bridged SSH workspace from the paired server with no direct SSH state', () => {
  const state = {
    repos: [pairedRepo],
    worktreesByRepo: {
      [repo.id]: [
        makeWorktree(worktreeId, 'Bridged workspace', {
          hostId: 'ssh:target',
          runtimeOwnerEnvironmentId: 'paired'
        })
      ]
    },
    sshConnectionStates: new Map()
  }
  expect(
    (['connected', 'disconnected'] as const).map((status) =>
      readQuickActionSshStatus({ ...state, sshStateByEnvironment: pairedSshState(status) })
    )
  ).toEqual(['connected', 'disconnected'])
})

it('skips runtime-owned SSH targets and still reads ordinary direct SSH state', () => {
  const state = {
    worktreesByRepo: { [repo.id]: [makeWorktree(worktreeId, 'SSH workspace')] },
    sshConnectionStates: new Map([['direct', sshState('direct', 'connected')]])
  }
  expect(
    ['runtime-ssh-vm', 'direct', 'missing'].map((connectionId) =>
      readQuickActionSshStatus({ ...state, repos: [{ ...repo, connectionId }] })
    )
  ).toEqual([null, 'connected', 'disconnected'])
})

it('keeps a remote workspace on its execution host when building the project window claim', () => {
  const remoteRepo = { ...repo, executionHostId: 'ssh:target' as const }
  const remoteWorktree = makeWorktree(worktreeId, 'Remote workspace', { hostId: 'ssh:target' })
  expect(resolveActiveProjectClaim({ repos: [remoteRepo] }, remoteWorktree)).toEqual({
    kind: 'project',
    hostId: 'ssh:target',
    repoId: repo.id
  })
})

it('uses the repo host for a workspace bridged through a paired server', () => {
  const bridgedRepo = { ...repo, executionHostId: 'runtime:paired' as const }
  const bridgedWorktree = makeWorktree(worktreeId, 'Bridged workspace', {
    hostId: 'ssh:target',
    runtimeOwnerEnvironmentId: 'paired'
  })
  expect(resolveActiveProjectClaim({ repos: [bridgedRepo] }, bridgedWorktree)).toEqual({
    kind: 'project',
    hostId: 'runtime:paired',
    repoId: repo.id
  })
})

it('uses runtimeOwnerEnvironmentId to pick one of several runtime repo registrations', () => {
  const hubARepo = { ...repo, executionHostId: 'runtime:hubA' as const }
  const hubBRepo = { ...repo, executionHostId: 'runtime:hubB' as const }
  const bridgedWorktree = makeWorktree(worktreeId, 'Bridged workspace', {
    hostId: 'ssh:target',
    runtimeOwnerEnvironmentId: 'hubB'
  })
  expect(resolveActiveProjectClaim({ repos: [hubARepo, hubBRepo] }, bridgedWorktree)).toEqual({
    kind: 'project',
    hostId: 'runtime:hubB',
    repoId: repo.id
  })
})

it('matches a single paired-server repo when the worktree has no runtime owner recorded', () => {
  const bridgedRepo = { ...repo, executionHostId: 'runtime:paired' as const }
  const bridgedWorktree = makeWorktree(worktreeId, 'Bridged workspace', { hostId: 'ssh:target' })
  expect(resolveActiveProjectClaim({ repos: [bridgedRepo] }, bridgedWorktree)).toEqual({
    kind: 'project',
    hostId: 'runtime:paired',
    repoId: repo.id
  })
})

it('does not invent a project claim when the repo is not loaded', () => {
  expect(
    resolveActiveProjectClaim({ repos: [] }, makeWorktree(worktreeId, 'Missing repo'))
  ).toBeNull()
})

it('builds the context claim from the workspace host when activeRepoId differs and twin repos share an id', () => {
  const localWorktree = makeWorktree(worktreeId, 'Local workspace')
  const remoteWorktree = makeWorktree(worktreeId, 'Remote workspace', { hostId: 'ssh:target' })
  const localRepo = { ...repo, executionHostId: 'local' as const }
  const remoteRepo = { ...repo, executionHostId: 'ssh:target' as const }
  const context = buildQuickActionContext({
    repos: [localRepo, remoteRepo],
    worktreesByRepo: { [repo.id]: [localWorktree, remoteWorktree] },
    activeRepoId: 'imported-repo',
    activeWorkspaceExecutionHostId: 'ssh:target'
  })
  expect(context.activeWorktree?.displayName).toBe('Remote workspace')
  expect(context.activeProjectClaim).toEqual({
    kind: 'project',
    hostId: 'ssh:target',
    repoId: repo.id
  })
})
