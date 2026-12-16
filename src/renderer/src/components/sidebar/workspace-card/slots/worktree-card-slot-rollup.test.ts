// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { getDefaultNotificationSettings } from '../../../../../../shared/notifications/notification-settings-defaults'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { collectLineageSlotTargets, selectWorkspaceShowsUnread } from './worktree-card-slot-rollup'

const LEAF = '22222222-2222-4222-8222-222222222222'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('retargets a cached unread descendant after its repository changes hosts', () => {
  const repo = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }
  const worktrees = [
    makeWorktree({ id: 'repo::/repo', repoId: repo.id }),
    makeWorktree({ id: 'repo::/child', repoId: repo.id, isUnread: true })
  ]
  const tree = { identities: worktrees.map(getWorktreeHostIdentity), worktrees, ends: [2, 2] }
  const source = { tree, index: 0, length: 1 }
  const target = () => collectLineageSlotTargets(useAppStore.getState(), source)[0]?.executionHostId
  useAppStore.setState({ repos: [repo], worktreesByRepo: { repo: worktrees } })
  expect(target()).toBe('local')
  useAppStore.setState({ repos: [{ ...repo, connectionId: 'server' }] })
  expect(target()).toBe('ssh:server')
})

it('keeps a muted workspace finished agent from reading unread once muted workspaces stop showing unread', () => {
  const repo = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }
  const child = makeWorktree({ id: 'repo::/child', repoId: repo.id })
  // A finished agent asks for a PR refresh, which this test doesn't need.
  useAppStore.setState({ refreshGitHubForWorktreeIfStale: vi.fn() })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { repo: [child] },
    tabsByWorktree: { [child.id]: [makeTab({ id: 'tab', worktreeId: child.id })] },
    terminalLayoutsByTabId: {
      tab: { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    },
    ptyIdsByTabId: { tab: ['pty-1'] }
  })
  const paneKey = `tab:${LEAF}`
  const report = (state: 'working' | 'done'): void =>
    useAppStore
      .getState()
      .setAgentStatus(
        paneKey,
        { state, prompt: 'fix it', agentType: 'claude' },
        '✳ Claude Code',
        undefined,
        {
          tabId: 'tab',
          worktreeId: child.id
        }
      )
  report('working')
  report('done')
  const showsUnread = (): boolean =>
    selectWorkspaceShowsUnread(
      useAppStore.getState(),
      useAppStore.getState().worktreesByRepo.repo[0]
    )
  expect(showsUnread()).toBe(true)

  useAppStore.setState({ notificationsMutedByWorktree: { [child.id]: true } })
  expect(showsUnread()).toBe(true)

  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home'),
      notifications: { ...getDefaultNotificationSettings(), mutedWorkspacesShowUnread: false }
    }
  })
  expect(showsUnread()).toBe(false)
})
