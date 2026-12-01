import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { projectStatus } from '@/components/native-chat/session/status/structured-agent-session-status-projection'

const FIXED_UPDATED_AT = 1_700_000_000_000

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {},
    runtimeAgentOrchestrationByPaneKey: {},
    remoteAgentOrchestrationByHost: {}
  })
})

it('preserves first workspace representative for a shared conversation when a later workspace updates on full resync', () => {
  const sessionId = 'shared-session-1'
  const paneKey = chatPaneKey(sessionId)
  const w1Tab = makeStructuredChatTab({
    id: 'tab-w1',
    entityId: sessionId,
    worktreeId: 'wt-1',
    agentSessionAgent: 'claude',
    label: 'Chat'
  })
  const w2Tab = makeStructuredChatTab({
    id: 'tab-w2',
    entityId: sessionId,
    worktreeId: 'wt-2',
    agentSessionAgent: 'claude',
    label: 'Chat'
  })
  if (!isStructuredTab(w1Tab) || !isStructuredTab(w2Tab)) {
    throw new Error('fixture tabs are not structured')
  }

  const w1List = [w1Tab]
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'wt-1': w1List,
      'wt-2': [w2Tab]
    }
  })
  useAppStore.getState().transactAgentStatuses((transaction) =>
    projectStatus(
      transaction,
      w1Tab,
      {
        sessionId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'working',
        latestPrompt: 'working',
        updatedAt: FIXED_UPDATED_AT
      },
      'live',
      null
    )
  )

  const currentRow = () =>
    useAppStore
      .getState()
      .agentStatusByPaneKey.projection.list('wt-1')
      .find((row) => row.paneKey === paneKey)

  expect(currentRow()?.tab.id).toBe('tab-w1')

  // Unaddressed full-resync updates only wt-2 while wt-1 keeps the exact same array reference.
  const w2Other = makeStructuredChatTab({
    id: 'tab-w2-other',
    entityId: 'other-session',
    worktreeId: 'wt-2',
    agentSessionAgent: 'claude',
    label: 'Other'
  })
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'wt-1': w1List,
      'wt-2': [w2Tab, w2Other]
    }
  })

  // Representative must remain wt-1's tab rather than flipping to wt-2's tab.
  expect(currentRow()?.tab.id).toBe('tab-w1')

  // Closing wt-1's tab hands representative ownership cleanly over to wt-2's surviving tab.
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'wt-1': [],
      'wt-2': [w2Tab]
    }
  })
  expect(currentRow()?.tab.id).toBe('tab-w2')
})

it('selects earlier untouched survivor over later dirty workspace when the representative tab closes', () => {
  const sessionId = 'shared-session-3way'
  const paneKey = chatPaneKey(sessionId)
  const w1Tab = makeStructuredChatTab({
    id: 'tab-w1',
    entityId: sessionId,
    worktreeId: 'wt-1',
    agentSessionAgent: 'claude',
    label: 'Chat'
  })
  const w2Tab = makeStructuredChatTab({
    id: 'tab-w2',
    entityId: sessionId,
    worktreeId: 'wt-2',
    agentSessionAgent: 'claude',
    label: 'Chat'
  })
  const w3Tab = makeStructuredChatTab({
    id: 'tab-w3',
    entityId: sessionId,
    worktreeId: 'wt-3',
    agentSessionAgent: 'claude',
    label: 'Chat'
  })
  if (!isStructuredTab(w1Tab) || !isStructuredTab(w2Tab) || !isStructuredTab(w3Tab)) {
    throw new Error('fixture tabs are not structured')
  }

  const w2List = [w2Tab]
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'wt-1': [w1Tab],
      'wt-2': w2List,
      'wt-3': [w3Tab]
    }
  })
  useAppStore.getState().transactAgentStatuses((transaction) =>
    projectStatus(
      transaction,
      w1Tab,
      {
        sessionId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'working',
        latestPrompt: 'working',
        updatedAt: FIXED_UPDATED_AT
      },
      'live',
      null
    )
  )

  const w3Other = makeStructuredChatTab({
    id: 'tab-w3-other',
    entityId: 'other-session-3',
    worktreeId: 'wt-3',
    agentSessionAgent: 'claude',
    label: 'Other'
  })
  // Close wt-1's rep tab while wt-2 stays untouched and wt-3 is edited in the same frame.
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'wt-1': [],
      'wt-2': w2List,
      'wt-3': [w3Tab, w3Other]
    }
  })

  const row = useAppStore
    .getState()
    .agentStatusByPaneKey.projection.list('wt-1')
    .find((entry) => entry.paneKey === paneKey)
  expect(row?.tab.id).toBe('tab-w2')
})

it('selects the first listed tab when a workspace prepends a duplicate structured tab for the same conversation', () => {
  const sessionId = 'shared-session-same-ws'
  const paneKey = chatPaneKey(sessionId)
  const tabA = makeStructuredChatTab({
    id: 'tab-a',
    entityId: sessionId,
    worktreeId: 'wt-1',
    agentSessionAgent: 'claude',
    label: 'Chat A'
  })
  const tabB = makeStructuredChatTab({
    id: 'tab-b',
    entityId: sessionId,
    worktreeId: 'wt-1',
    agentSessionAgent: 'claude',
    label: 'Chat B'
  })
  if (!isStructuredTab(tabA) || !isStructuredTab(tabB)) {
    throw new Error('fixture tabs are not structured')
  }

  useAppStore.setState({ unifiedTabsByWorktree: { 'wt-1': [tabB] } })
  useAppStore.getState().transactAgentStatuses((transaction) =>
    projectStatus(
      transaction,
      tabB,
      {
        sessionId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'working',
        latestPrompt: 'working',
        updatedAt: FIXED_UPDATED_AT
      },
      'live',
      null
    )
  )

  // Prepending tabA before tabB in the same workspace makes tabA the first listed representative.
  useAppStore.setState({ unifiedTabsByWorktree: { 'wt-1': [tabA, tabB] } })

  const row = useAppStore
    .getState()
    .agentStatusByPaneKey.projection.list('wt-1')
    .find((entry) => entry.paneKey === paneKey)
  expect(row?.tab.id).toBe('tab-a')
})
