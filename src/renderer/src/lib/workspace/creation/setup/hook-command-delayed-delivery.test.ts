import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAppStore } from '@/store/index'
import * as route from '@/lib/workspace/ownership/worktree-operation-route'
import {
  queueHookCommandsForFirstWorktreeTab,
  resetHookCommandDelayedDeliveryForTests
} from './hook-command-delayed-delivery'

function makeTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function makeWorktree(id: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: '/worktrees/shared',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'shared',
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

afterEach(() => {
  resetHookCommandDelayedDeliveryForTests()
  vi.restoreAllMocks()
})

describe('hook-command-delayed-delivery executionHostId isolation', () => {
  it('never flushes a paired runtime host delivery into a local terminal, and flushes once ownership matches the paired host', () => {
    const worktreeId = 'repo-1::/worktrees/shared'
    const deliver = vi.fn()
    const worktree = makeWorktree(worktreeId)

    const routeSpy = vi.spyOn(route, 'resolveWorktreeOperationRouteResult').mockReturnValue({
      kind: 'resolved',
      route: { executionHostId: 'local', runtimeEnvironmentId: null }
    })

    useAppStore.setState({
      tabsByWorktree: {
        [worktreeId]: [makeTab('local-tab-1', worktreeId)]
      },
      getKnownWorktreeById: (id, hostId) =>
        id === worktreeId && (!hostId || hostId === 'runtime:remote-box' || hostId === 'local')
          ? worktree
          : undefined
    })

    queueHookCommandsForFirstWorktreeTab({
      worktreeId,
      executionHostId: 'runtime:remote-box',
      deliver
    })

    // Must NOT fire into the local terminal tab even though tabsByWorktree[worktreeId][0] exists.
    expect(deliver).not.toHaveBeenCalled()

    // Now switch ownership to the matching paired runtime host.
    routeSpy.mockReturnValue({
      kind: 'resolved',
      route: { executionHostId: 'runtime:remote-box', runtimeEnvironmentId: 'remote-box' }
    })
    useAppStore.setState({
      tabsByWorktree: {
        [worktreeId]: [makeTab('remote-tab-1', worktreeId)]
      }
    })

    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith(expect.anything(), 'remote-tab-1')
  })

  it.each([
    ['stamped with only the server environment', { runtimeOwnerEnvironmentId: 'env1' }],
    ['an SSH host the server proxies', { hostId: 'ssh:t1', runtimeOwnerEnvironmentId: 'env1' }],
    ['stamped with the server host', { hostId: 'runtime:env1' }]
  ] as const)(
    'delivers a paired server delivery to an unfocused worktree %s (real route resolver)',
    (_label, stamp) => {
      const worktreeId = 'repo-1::/worktrees/shared'
      const deliver = vi.fn()
      const worktree = { ...makeWorktree(worktreeId), ...stamp }
      useAppStore.setState({
        repos: [],
        worktreesByRepo: { 'repo-1': [worktree] },
        activeWorktreeId: null,
        activeWorkspaceExecutionHostId: null,
        tabsByWorktree: {},
        getKnownWorktreeById: (id) => (id === worktreeId ? worktree : undefined)
      })

      queueHookCommandsForFirstWorktreeTab({
        worktreeId,
        executionHostId: 'runtime:env1',
        deliver
      })
      expect(deliver).not.toHaveBeenCalled()

      useAppStore.setState({ tabsByWorktree: { [worktreeId]: [makeTab('tab-1', worktreeId)] } })
      expect(deliver).toHaveBeenCalledWith(expect.anything(), 'tab-1')
    }
  )

  it('keeps a paired server delivery out of a worktree owned by a different server (real route resolver)', () => {
    const worktreeId = 'repo-1::/worktrees/shared'
    const deliver = vi.fn()
    const worktree = { ...makeWorktree(worktreeId), hostId: 'runtime:env2' as const }
    useAppStore.setState({
      repos: [],
      worktreesByRepo: { 'repo-1': [worktree] },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null,
      tabsByWorktree: { [worktreeId]: [makeTab('other-server-tab', worktreeId)] },
      getKnownWorktreeById: (id) => (id === worktreeId ? worktree : undefined)
    })

    queueHookCommandsForFirstWorktreeTab({ worktreeId, executionHostId: 'runtime:env1', deliver })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('flushes on active host-selection update without tab or catalog ref changes', () => {
    const worktreeId = 'repo-1::/worktrees/shared'
    const deliver = vi.fn()
    const worktree = makeWorktree(worktreeId)
    useAppStore.setState({
      repos: [],
      worktreesByRepo: { 'repo-1': [worktree] },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null,
      tabsByWorktree: { [worktreeId]: [makeTab('remote-tab-1', worktreeId)] },
      getKnownWorktreeById: (id) => (id === worktreeId ? worktree : undefined)
    })

    queueHookCommandsForFirstWorktreeTab({
      worktreeId,
      executionHostId: 'runtime:env1',
      deliver
    })
    expect(deliver).not.toHaveBeenCalled()

    // Route-only state change: tabsByWorktree and worktreesByRepo keep the same references.
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'runtime:env1'
    })
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith(expect.anything(), 'remote-tab-1')
  })

  it('flushes on repos-only route update without tab or worktree catalog ref changes', () => {
    const worktreeId = 'repo-1::/worktrees/shared'
    const deliver = vi.fn()
    const worktree = makeWorktree(worktreeId)
    useAppStore.setState({
      repos: [],
      worktreesByRepo: { 'repo-1': [worktree] },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null,
      tabsByWorktree: { [worktreeId]: [makeTab('remote-tab-2', worktreeId)] },
      getKnownWorktreeById: (id) => (id === worktreeId ? worktree : undefined)
    })

    queueHookCommandsForFirstWorktreeTab({
      worktreeId,
      executionHostId: 'runtime:env1',
      deliver
    })
    expect(deliver).not.toHaveBeenCalled()

    useAppStore.setState({
      repos: [
        {
          id: 'repo-1',
          path: '/repos/repo-1',
          displayName: 'repo-1',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'runtime:env1'
        }
      ]
    })
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith(expect.anything(), 'remote-tab-2')
  })

  it('flushes when only the restored session owner, a folder route input, changes', () => {
    const worktreeId = 'repo-1::/worktrees/shared'
    const deliver = vi.fn()
    const worktree = makeWorktree(worktreeId)
    const routeSpy = vi.spyOn(route, 'resolveWorktreeOperationRouteResult').mockReturnValue({
      kind: 'resolved',
      route: { executionHostId: 'local', runtimeEnvironmentId: null }
    })
    useAppStore.setState({
      tabsByWorktree: { [worktreeId]: [makeTab('remote-tab-3', worktreeId)] },
      getKnownWorktreeById: (id) => (id === worktreeId ? worktree : undefined)
    })

    queueHookCommandsForFirstWorktreeTab({ worktreeId, executionHostId: 'runtime:env1', deliver })
    expect(deliver).not.toHaveBeenCalled()

    routeSpy.mockReturnValue({
      kind: 'resolved',
      route: { executionHostId: 'runtime:env1', runtimeEnvironmentId: 'env1' }
    })
    useAppStore.setState({ restoredRuntimeHostIdByWorkspaceSessionKey: { other: 'runtime:env1' } })
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith(expect.anything(), 'remote-tab-3')
  })
})
