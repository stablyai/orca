import { afterEach, expect, it, vi } from 'vitest'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { useAppStore } from '@/store/index'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { chatPaneAddressTabId } from '#shared/agent-session/view/chat-pane-address'
import { revealDashboardAgent } from './reveal-dashboard-agent'

vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: vi.fn(() => true)
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn(() => true)
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: vi.fn(() => true)
}))

const WT = 'repo::/srv/wt'

const chatTab = (overrides: Partial<Tab> = {}): Tab => ({
  id: 'uuid-1',
  entityId: 's1',
  groupId: 'g',
  worktreeId: WT,
  executionHostId: 'runtime:env-1',
  contentType: 'agent-session',
  agentSessionAgent: 'codex',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  ...overrides
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.mocked(activateAndRevealWorkspace).mockClear()
  vi.mocked(activateStructuredAgentSessionTab).mockClear()
  vi.mocked(revealTerminalPane).mockClear()
})

it('reveals the chat tab behind a card whose tabId is the conversation address', () => {
  const tab = chatTab()
  useAppStore.setState({ unifiedTabsByWorktree: { [WT]: [tab] } })

  const shown = revealDashboardAgent({
    repoId: 'repo',
    worktreeId: WT,
    tabId: chatPaneAddressTabId('s1'),
    leafId: null
  })

  expect(shown).toBe(true)
  expect(revealTerminalPane).not.toHaveBeenCalled()
  expect(activateAndRevealWorkspace).toHaveBeenCalledWith(
    WT,
    expect.objectContaining({ executionHostId: 'runtime:env-1' })
  )
  expect(activateStructuredAgentSessionTab).toHaveBeenCalledWith(
    expect.objectContaining({ worktreeId: WT, tabId: 'uuid-1', flashPane: true })
  )
})

it('still resolves a chat whose tab id carries the address itself', () => {
  const address = chatPaneAddressTabId('s1')
  useAppStore.setState({
    unifiedTabsByWorktree: { [WT]: [chatTab({ id: address })] }
  })

  expect(
    revealDashboardAgent({ repoId: 'repo', worktreeId: WT, tabId: address, leafId: null })
  ).toBe(true)
  expect(revealTerminalPane).not.toHaveBeenCalled()
  expect(activateStructuredAgentSessionTab).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: address })
  )
})

it('falls through to the terminal pane when no chat tab matches the address', () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WT]: [chatTab({ id: 'term-1', entityId: 'term-1', contentType: 'terminal' })]
    }
  })

  const shown = revealDashboardAgent({
    repoId: 'repo',
    worktreeId: WT,
    tabId: chatPaneAddressTabId('ghost'),
    leafId: null
  })

  expect(shown).toBe(true)
  expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()
  expect(revealTerminalPane).toHaveBeenCalledWith(
    { worktreeId: WT, tabId: chatPaneAddressTabId('ghost'), leafId: null, executionHostId: null },
    expect.objectContaining({ showWorkspaceList: false })
  )
})
