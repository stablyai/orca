import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot
} from '../../activity/threads/activity-thread-projection'
import { activityThreadStatusId } from '../../activity/threads/activity-thread-presentation'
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

it('lists a resumed CLI agent idle at its prompt as finished, not as an empty launch row', () => {
  const wtId = 'repo-1::/wt/1'
  const relaunched = paneKeyForTab('tab-relaunched', 1)
  const typed = paneKeyForTab('tab-typed', 2)
  // `claude --resume` reports only SessionStart: a done row marked as a session boundary.
  const resumed = (paneKey: string, tabId: string) =>
    makeStatusEntry(paneKey, {
      tabId,
      worktreeId: wtId,
      state: 'done',
      sessionBoundary: true,
      prompt: '',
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
        makeTerminalTab('tab-relaunched', wtId, 'Claude Code', { launchAgent: 'claude' }),
        makeTerminalTab('tab-typed', wtId, 'Claude Code')
      ]
    },
    unifiedTabsByWorktree: {
      [wtId]: ['tab-relaunched', 'tab-typed'].map((id) =>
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
    ptyIdsByTabId: { 'tab-relaunched': ['pty-relaunched'], 'tab-typed': ['pty-typed'] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [relaunched, resumed(relaunched, 'tab-relaunched')],
      [typed, resumed(typed, 'tab-typed')]
    ])
  })

  const inputs = getActivityThreadInputs('all')
  const rows = sidebarThreads(
    readActivityThreadSnapshot('all', inputs),
    inputs.chatNames,
    'New thread',
    () => false
  )

  expect(rows.map((row) => row.paneKey).sort()).toEqual([relaunched, typed].sort())
  for (const row of rows) {
    expect(row.paneEntry?.state).toBe('done')
    expect(activityThreadStatusId(row)).toBe('done')
  }
})
