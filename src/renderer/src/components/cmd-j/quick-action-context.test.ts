import { afterEach, beforeEach, expect, it } from 'vitest'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { makeRepo, makeWorktree } from '../worktree-jump/worktree-jump-palette-test-fixtures'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  buildCmdJQuickActionContext,
  getCurrentWorkspaceActionAvailability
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
