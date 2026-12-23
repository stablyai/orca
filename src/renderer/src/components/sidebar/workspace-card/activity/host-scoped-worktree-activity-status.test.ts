import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { selectWorktreeActivityStatus } from './use-worktree-activity-status'

it('keeps same-ID workspace activity separate by host, including terminal-only activity', () => {
  const id = 'repo::/workspace'
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/workspace', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      repo: [
        makeWorktree({ id, repoId: 'repo', hostId: 'local' }),
        makeWorktree({ id, repoId: 'repo', hostId: 'runtime:remote' })
      ]
    },
    tabsByWorktree: {
      [id]: [
        makeTab({ id: 'own', worktreeId: id, ptyId: 'own-pty', title: '⠋ Claude Code' }),
        makeTab({ id: 'twin', worktreeId: id, ptyId: 'remote:remote@@twin', title: 'Shell' })
      ]
    },
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: { own: ['own-pty'], twin: ['remote:remote@@twin'] },
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {}
  })
  useAppStore
    .getState()
    .setAgentStatus(
      'twin:1',
      { state: 'blocked', prompt: 'Confirm', agentType: 'claude' },
      undefined,
      undefined,
      { tabId: 'twin', worktreeId: id }
    )
  let state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('working')
  expect(selectWorktreeActivityStatus(state, id, 'runtime:remote')).toBe('permission')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('working')

  useAppStore.setState({
    tabsByWorktree: {
      [id]: [
        makeTab({ id: 'own', worktreeId: id, ptyId: 'own-pty', title: 'Shell' }),
        makeTab({ id: 'twin', worktreeId: id, ptyId: 'remote:remote@@twin', title: 'Shell' })
      ]
    }
  })
  useAppStore
    .getState()
    .setAgentStatus(
      'twin:1',
      { state: 'working', prompt: 'Continue', agentType: 'claude' },
      undefined,
      undefined,
      { tabId: 'twin', worktreeId: id }
    )
  state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id, 'runtime:remote')).toBe('working')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('active')
})
