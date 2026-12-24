import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot
} from '../../activity/threads/activity-thread-projection'
import {
  BASE_NOW,
  makeRepo,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab
} from '../../activity/threads/activity-thread-projection.test-fixture'
import { sidebarThreads } from './sidebar-threads'

const initialAppState = useAppStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  useAppStore.setState(initialAppState, true)
})

afterEach(() => {
  useAppStore.setState(initialAppState, true)
  vi.useRealTimers()
})

it('lists a resumed CLI agent as finished and keeps an unused one on its launch row', () => {
  const wtId = 'repo-1::/wt/1'
  const relaunched = paneKeyForTab('tab-relaunched', 1)
  const typed = paneKeyForTab('tab-typed', 2)
  const unused = paneKeyForTab('tab-unused', 3)
  const savedTitle = (sessionId: string) =>
    ({
      aiVaultTitle: { agent: 'claude', sessionId, title: 'fix the login bug', kind: 'fallback' }
    }) as const
  // Every CLI start reports only SessionStart: a done row marked as a session boundary.
  const started = (paneKey: string, tabId: string) =>
    makeStatusEntry(paneKey, {
      tabId,
      worktreeId: wtId,
      state: 'done',
      sessionBoundary: true,
      prompt: '',
      providerSession: { key: 'session_id', id: `session-${tabId}` },
      stateStartedAt: BASE_NOW - 3_600_000,
      updatedAt: BASE_NOW - 3_600_000
    })
  useAppStore.setState({
    repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
    worktreesByRepo: {
      'repo-1': [makeWorktree(wtId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
    },
    tabsByWorktree: {
      [wtId]: [
        makeTerminalTab('tab-relaunched', wtId, 'Claude Code', {
          launchAgent: 'claude',
          ...savedTitle('session-tab-relaunched')
        }),
        makeTerminalTab('tab-typed', wtId, 'Claude Code', savedTitle('session-tab-typed')),
        makeTerminalTab('tab-unused', wtId, 'Claude Code', {
          launchAgent: 'claude',
          ...savedTitle('session-before')
        })
      ]
    },
    unifiedTabsByWorktree: {
      [wtId]: ['tab-relaunched', 'tab-typed', 'tab-unused'].map((id) =>
        makeUnifiedTab({
          id: `ut-${id}`,
          entityId: id,
          worktreeId: wtId,
          groupId: 'g-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'Claude Code'
        })
      )
    },
    ptyIdsByTabId: {
      'tab-relaunched': ['pty-relaunched'],
      'tab-typed': ['pty-typed'],
      'tab-unused': ['pty-unused']
    },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [relaunched, started(relaunched, 'tab-relaunched')],
      [typed, started(typed, 'tab-typed')],
      [unused, started(unused, 'tab-unused')]
    ])
  })

  const inputs = getActivityThreadInputs('all')
  const rows = sidebarThreads(
    readActivityThreadSnapshot('all', inputs),
    inputs.chatNames,
    'New thread',
    () => false
  )

  expect(
    rows
      .map((row) => [row.paneKey, row.paneTitle, row.paneEntry?.state])
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  ).toEqual([
    ['launch-tab-unused', 'New thread', undefined],
    [relaunched, 'fix the login bug', 'done'],
    [typed, 'fix the login bug', 'done']
  ])
})
