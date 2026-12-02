import { afterEach, describe, expect, it } from 'vitest'
import { isAiVaultTitleAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '@/store/index'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { collectAgentPaneConversations } from './pane-agent-conversations'
import { createAgentPaneConversationIndex } from './pane-agent-conversation-index'

const LEAF_A = '00000000-0000-4000-8000-000000000001'
const LEAF_B = '00000000-0000-4000-8000-000000000002'

function makeTab(worktreeId: string, id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title: 'Claude',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...extra
  }
}

function makeLive(
  worktreeId: string,
  tabId: string,
  leafId: string,
  sessionId: string | null,
  agentType: 'claude' | 'codex' = 'claude'
): AgentStatusEntry {
  return {
    state: 'working',
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    agentType,
    paneKey: `${tabId}:${leafId}`,
    tabId,
    worktreeId,
    ...(sessionId ? { providerSession: { key: 'session_id' as const, id: sessionId } } : {}),
    stateHistory: []
  }
}

function resetStore(): void {
  useAppStore.setState({
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    repos: [],
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {}
  })
}

afterEach(resetStore)

describe('pane agent conversation index invariants', () => {
  it('preserves active-pane precedence and iteration-order tie-breaking across moves and in-place session gain', () => {
    const paneA = `tab-1:${LEAF_A}`
    const paneB = `tab-1:${LEAF_B}`
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { 'wt-1': [makeTab('wt-1', 'tab-1')] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: LEAF_B,
          expandedLeafId: null
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneA, makeLive('wt-1', 'tab-1', LEAF_A, null)],
        [paneB, makeLive('wt-1', 'tab-1', LEAF_B, 'live-b')]
      ]),
      agentConversationsByPaneKey: {
        [paneB]: {
          agent: 'codex',
          executionHostId: 'local',
          connectionId: null,
          paneKey: paneB,
          worktreeId: 'wt-1',
          providerSession: { key: 'session_id', id: 'last-b' }
        }
      }
    })

    const index = createAgentPaneConversationIndex(isAiVaultTitleAgent)
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')?.providerSession.id).toBe('live-b')

    // Removing live B lets active last-reported B (100) beat non-active live A (30) once A gains a session.
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [paneA, makeLive('wt-1', 'tab-1', LEAF_A, 'live-a')],
        [paneB, null]
      ])
    }))
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')?.providerSession.id).toBe('last-b')
    expect(index.getByTabId('tab-1')?.refresh).toBe(false)

    // Removing last-reported B and re-adding live B puts B after A; with no active leaf, A (earlier in Map) wins.
    useAppStore.setState((s) => ({
      agentConversationsByPaneKey: replaceRecordEntries<
        (typeof s.agentConversationsByPaneKey)[string]
      >(s.agentConversationsByPaneKey, [[paneB, null]]),
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [paneB, makeLive('wt-1', 'tab-1', LEAF_B, 'live-b-readded')]
      ]),
      terminalLayoutsByTabId: replaceRecordEntries<(typeof s.terminalLayoutsByTabId)[string]>(
        s.terminalLayoutsByTabId,
        [['tab-1', { ...s.terminalLayoutsByTabId['tab-1'], activeLeafId: null }]]
      )
    }))
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')?.providerSession.id).toBe('live-a')

    // Deleting then re-adding A in one batch moves A to the end, so B wins tie-break.
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [paneA, null],
        [paneA, makeLive('wt-1', 'tab-1', LEAF_A, 'live-a-moved')]
      ])
    }))
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')?.providerSession.id).toBe('live-b-readded')
    index.clear()
  })

  it('tracks host-named flips, duplicate tab owners, and late host-ownership matches incrementally', () => {
    const pane = `tab-1:${LEAF_A}`
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: {
        'wt-1': [makeTab('wt-1', 'tab-1')],
        'wt-2': [makeTab('wt-2', 'tab-1', { sessionTitleFromHost: true })]
      },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: LEAF_A },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        }
      },
      agentConversationsByPaneKey: {
        [pane]: {
          agent: 'claude',
          executionHostId: 'runtime:env-1',
          connectionId: null,
          paneKey: pane,
          worktreeId: 'wt-1',
          providerSession: { key: 'session_id', id: 'remote-session' }
        }
      }
    })

    const index = createAgentPaneConversationIndex(isAiVaultTitleAgent, {
      skipHostNamedTabs: true
    })
    index.sync(useAppStore.getState())
    // wt-2 owns tab-1 (last in order) and is host-named -> skipped.
    expect(index.getByTabId('tab-1')).toBeUndefined()

    // Closing wt-2's copy hands ownership back to wt-1, but wt-1 is still 'local' so remote-session is rejected.
    useAppStore.setState((s) => ({
      tabsByWorktree: replaceTabBuckets<TerminalTab>(s.tabsByWorktree, [['wt-2', []]])
    }))
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')).toBeUndefined()

    // Once active workspace host resolves to runtime:env-1, wt-1's last-reported candidate becomes valid.
    useAppStore.setState({ activeWorkspaceExecutionHostId: 'runtime:env-1' })
    const res = index.sync(useAppStore.getState())
    expect(res.changed).toBe(true)
    expect(index.getByTabId('tab-1')?.providerSession.id).toBe('remote-session')
    expect(index.getByTabId('tab-1')?.executionHostId).toBe('runtime:env-1')

    // Flipping sessionTitleFromHost hides it again.
    useAppStore.setState((s) => ({
      tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
        ['wt-1', [makeTab('wt-1', 'tab-1', { sessionTitleFromHost: true })]]
      ])
    }))
    index.sync(useAppStore.getState())
    expect(index.getByTabId('tab-1')).toBeUndefined()
    expect(
      collectAgentPaneConversations(useAppStore.getState(), isAiVaultTitleAgent, {
        skipHostNamedTabs: true
      })
    ).toEqual([])
    index.clear()
  })

  it('reads staged AcceptedAgentStatuses drafts before prepare() consistently with entries()', () => {
    const paneA = `tab-1:${LEAF_A}`
    const paneB = `tab-1:${LEAF_B}`
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { 'wt-1': [makeTab('wt-1', 'tab-1')] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: '',
          expandedLeafId: null
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneA, makeLive('wt-1', 'tab-1', LEAF_A, 's-a')]
      ])
    })

    const state = useAppStore.getState()
    const staged = state.agentStatusByPaneKey.replace([
      [paneA, null],
      [paneB, makeLive('wt-1', 'tab-1', LEAF_B, 's-b')]
    ])
    const found = collectAgentPaneConversations(
      { ...state, agentStatusByPaneKey: staged },
      isAiVaultTitleAgent,
      { tab: { worktreeId: 'wt-1', tabId: 'tab-1' } }
    )
    expect(found).toHaveLength(1)
    expect(found[0]?.providerSession.id).toBe('s-b')
  })

  it('preserves base candidate order (last-reported, sleeping, then live) across tabs', () => {
    const paneA = `tab-a:${LEAF_A}`
    const paneB = `tab-b:${LEAF_B}`
    useAppStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { 'wt-1': [makeTab('wt-1', 'tab-a'), makeTab('wt-1', 'tab-b')] },
      terminalLayoutsByTabId: {
        'tab-a': {
          root: { type: 'leaf', leafId: LEAF_A },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        },
        'tab-b': {
          root: { type: 'leaf', leafId: LEAF_B },
          activeLeafId: LEAF_B,
          expandedLeafId: null
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneB, makeLive('wt-1', 'tab-b', LEAF_B, 'shared-session')],
        [paneA, makeLive('wt-1', 'tab-a', LEAF_A, 'shared-session')]
      ]),
      agentConversationsByPaneKey: {
        [paneA]: {
          agent: 'claude',
          executionHostId: 'local',
          connectionId: null,
          paneKey: paneA,
          worktreeId: 'wt-1',
          providerSession: { key: 'session_id', id: 'shared-session' }
        }
      }
    })

    const collected = collectAgentPaneConversations(useAppStore.getState(), isAiVaultTitleAgent)
    expect(collected.map((c) => c.tabId)).toEqual(['tab-a', 'tab-b'])

    const index = createAgentPaneConversationIndex(isAiVaultTitleAgent)
    index.sync(useAppStore.getState())
    expect(index.list().map((c) => c.tabId)).toEqual(['tab-a', 'tab-b'])
    index.clear()
  })
})
