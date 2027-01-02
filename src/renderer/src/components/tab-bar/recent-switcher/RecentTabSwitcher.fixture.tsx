import { defineFixture } from '@/component-fixtures/component-fixture'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import RecentTabSwitcher from './RecentTabSwitcher'

const worktreeId = 'repo-1::/workspaces/storefront'
const groupId = 'group-1'

function makeTerminal(id: string, title: string, launchAgent?: TuiAgent): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...(launchAgent ? { launchAgent } : {})
  }
}

const terminals = [
  makeTerminal('claude', 'Fix checkout totals', 'claude'),
  makeTerminal('codex', 'Review cart tests', 'codex'),
  makeTerminal('gemini', 'Draft release notes', 'gemini'),
  makeTerminal('shell', 'pnpm dev')
]

const tabs: Tab[] = [
  ...terminals.map((terminal): Tab => ({
    id: terminal.id,
    entityId: terminal.id,
    groupId,
    worktreeId,
    contentType: 'terminal',
    label: terminal.title,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  })),
  {
    id: 'chat',
    entityId: 'chat',
    groupId,
    worktreeId,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Plan the cart redesign',
    customLabel: 'Plan the cart redesign',
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
]

export const agentTabs = defineFixture({
  width: 480,
  store: {
    activeView: 'terminal',
    activeWorktreeId: worktreeId,
    activeTabType: 'terminal',
    activeTabId: 'claude',
    activeGroupIdByWorktree: { [worktreeId]: groupId },
    groupsByWorktree: {
      [worktreeId]: [
        { id: groupId, worktreeId, activeTabId: 'claude', tabOrder: tabs.map(({ id }) => id) }
      ]
    },
    unifiedTabsByWorktree: { [worktreeId]: tabs },
    tabsByWorktree: { [worktreeId]: terminals }
  },
  render: () => (
    <div className="h-80">
      <RecentTabSwitcher />
    </div>
  ),
  interact: async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true })
    )
    // The overlay loads on the first Ctrl+Tab.
    while (!document.querySelector('[role="listbox"]')) {
      await new Promise(requestAnimationFrame)
    }
  }
})
