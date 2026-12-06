// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { getSavedTerminalSessionName } from './terminal-session-names'

const WT = 'wt-1'
const LEAF = '00000000-0000-4000-8000-000000000001'

/** One local worktree with one terminal tab running a Claude session. */
function seedClaudeTab(sessionId: string): void {
  const tab: TerminalTab = {
    id: 'tab-1',
    ptyId: null,
    worktreeId: WT,
    title: 'claude',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree: { [WT]: [tab] },
    terminalLayoutsByTabId: {
      'tab-1': { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        `tab-1:${LEAF}`,
        {
          state: 'working',
          prompt: '',
          updatedAt: 1,
          stateStartedAt: 1,
          agentType: 'claude',
          paneKey: `tab-1:${LEAF}`,
          tabId: 'tab-1',
          worktreeId: WT,
          providerSession: { key: 'session_id', id: sessionId },
          stateHistory: []
        }
      ]
    ]),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {},
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
}

// STA-11180: a tab renamed and then closed (Ctrl+W) must not come back under its old title.
describe('a renamed agent tab keeps its name after the user closes it', () => {
  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('keeps the name for Session History and for reopening the closed tab', () => {
    seedClaudeTab('s-1')
    useAppStore.getState().setTabCustomTitle('tab-1', 'My name')
    useAppStore.getState().closeTab('tab-1')
    expect(useAppStore.getState().tabsByWorktree[WT] ?? []).toHaveLength(0)
    expect(getSavedTerminalSessionName('local', 'claude', 's-1')).toBe('My name')
    expect(useAppStore.getState().recentlyClosedTerminalTabsByWorktree[WT]?.[0]?.customTitle).toBe(
      'My name'
    )
  })

  it('reopening the tab and resuming its session from History both show the name', () => {
    seedClaudeTab('s-2')
    useAppStore.getState().setTabCustomTitle('tab-1', 'Renamed')
    useAppStore.getState().closeTab('tab-1')
    expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
    expect((useAppStore.getState().tabsByWorktree[WT] ?? []).map((tab) => tab.customTitle)).toEqual(
      ['Renamed']
    )
    const { tabId } = launchAiVaultSessionInNewTab({
      agent: 'claude',
      worktreeId: WT,
      command: 'claude --resume s-2',
      providerSession: { key: 'session_id', id: 's-2' }
    })
    const resumed = useAppStore.getState().tabsByWorktree[WT]?.find((tab) => tab.id === tabId)
    expect(resumed?.customTitle).toBe('Renamed')
  })

  it('saves no name for an unrenamed tab and forgets a cleared one', () => {
    seedClaudeTab('s-3')
    useAppStore.getState().closeTab('tab-1')
    expect(getSavedTerminalSessionName('local', 'claude', 's-3')).toBeNull()

    seedClaudeTab('s-4')
    useAppStore.getState().setTabCustomTitle('tab-1', 'Temp')
    useAppStore.getState().setTabCustomTitle('tab-1', null)
    useAppStore.getState().closeTab('tab-1')
    expect(getSavedTerminalSessionName('local', 'claude', 's-4')).toBeNull()
  })
})
