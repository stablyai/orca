import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { selectWorktreeActivityStatus } from './use-worktree-activity-status'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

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

it('excludes sleeping Done rows from the workspace dot while keeping the agent row visible', () => {
  const id = 'repo::/slept'
  const ownTab = makeTab({ id: 'own', worktreeId: id, ptyId: 'own-pty', title: 'Shell' })
  const awakeTab = makeTab({ id: 'awake', worktreeId: id, ptyId: 'awake-pty', title: 'Shell' })
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/slept', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: { repo: [makeWorktree({ id, repoId: 'repo', hostId: 'local' })] },
    tabsByWorktree: { [id]: [ownTab] },
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: { own: ['own-pty'] },
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {}
  })
  useAppStore
    .getState()
    .setAgentStatus(
      'own:1',
      { state: 'done', prompt: 'Finish', agentType: 'claude' },
      undefined,
      undefined,
      { tabId: 'own', worktreeId: id }
    )
  let state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id)).toBe('done')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('done')

  useAppStore.getState().setAgentStatus(
    'own:1',
    {
      state: 'done',
      prompt: 'Finish',
      agentType: 'claude',
      paneSleep: { ptyId: 'own-pty' },
      subagents: [{ id: 'sub-1', agentType: 'claude', state: 'working', startedAt: 1_000 }]
    },
    undefined,
    undefined,
    { tabId: 'own', worktreeId: id }
  )
  useAppStore.setState({ ptyIdsByTabId: {} })
  useAppStore.getState().dropAgentStatusByWorktree(id, { shutdownReason: 'manual-sleep' })
  state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id)).toBe('inactive')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('inactive')
  const sleptRows = state.agentStatusByPaneKey.projection.list(id)
  expect(sleptRows.find((row) => row.paneKey === 'own:1')?.state).toBe('done')
  expect(sleptRows.some((row) => row.rowSource === 'subagent')).toBe(true)
  expect(sleptRows.every((row) => row.entry.paneSleep?.ptyId === 'own-pty')).toBe(true)

  useAppStore.setState({
    tabsByWorktree: { [id]: [ownTab, awakeTab] },
    ptyIdsByTabId: { awake: ['awake-pty'] }
  })
  state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id)).toBe('active')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('active')

  useAppStore
    .getState()
    .setAgentStatus(
      'own:1',
      { state: 'done', prompt: 'Finish', agentType: 'claude' },
      undefined,
      undefined,
      { tabId: 'own', worktreeId: id }
    )
  useAppStore.setState({
    tabsByWorktree: { [id]: [ownTab] },
    ptyIdsByTabId: { own: ['own-pty'] }
  })
  state = useAppStore.getState()
  expect(selectWorktreeActivityStatus(state, id)).toBe('done')
  expect(selectWorktreeActivityStatus(state, id, 'local')).toBe('done')
})
