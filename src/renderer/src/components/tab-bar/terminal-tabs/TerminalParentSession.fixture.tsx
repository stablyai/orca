import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import TabBar from '../TabBar'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

const WORKSPACE_ID = 'fixture-parent-session-tabs'
const GROUP_ID = 'fixture-parent-session-group'
const PARENT_SESSION_ID = '11111111-1111-4111-8111-111111111111'
const CHAT_TAB_ID = `chat:${PARENT_SESSION_ID}`
const BOUND_TAB_ID = '22222222-2222-4222-8222-222222222222'
const PLAIN_TAB_ID = '33333333-3333-4333-8333-333333333333'

const noop = (): void => {}

const terminalTabs: TerminalTab[] = [
  {
    id: BOUND_TAB_ID,
    worktreeId: WORKSPACE_ID,
    ptyId: 'pty-bound-1',
    title: 'PR #42 · orca',
    customTitle: 'PR #42 · orca',
    color: null,
    sortOrder: 1,
    createdAt: 1,
    parentSessionId: PARENT_SESSION_ID
  },
  {
    id: PLAIN_TAB_ID,
    worktreeId: WORKSPACE_ID,
    ptyId: 'pty-plain-1',
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 2,
    createdAt: 2
  }
]

const unifiedTabs: Tab[] = [
  {
    id: CHAT_TAB_ID,
    entityId: PARENT_SESSION_ID,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Land PR #42',
    customLabel: 'Land PR #42',
    color: null,
    sortOrder: 0,
    createdAt: 0
  },
  {
    id: BOUND_TAB_ID,
    entityId: BOUND_TAB_ID,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'terminal',
    label: 'PR #42 · orca',
    customLabel: 'PR #42 · orca',
    color: null,
    sortOrder: 1,
    createdAt: 1
  },
  {
    id: PLAIN_TAB_ID,
    entityId: PLAIN_TAB_ID,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'terminal',
    label: 'Terminal 1',
    customLabel: null,
    color: null,
    sortOrder: 2,
    createdAt: 2
  }
]

function setupStore(): void {
  useAppStore.setState({
    tabsByWorktree: { [WORKSPACE_ID]: terminalTabs },
    unifiedTabsByWorktree: { [WORKSPACE_ID]: unifiedTabs }
  })
}

function ParentSessionTabBar(): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState(BOUND_TAB_ID)
  return (
    <DndContext>
      <div className="bg-background pb-28">
        <div className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={terminalTabs}
            activeTabId={activeTabId}
            activeTabType="terminal"
            worktreeId={WORKSPACE_ID}
            groupId={GROUP_ID}
            tabBarOrder={[CHAT_TAB_ID, BOUND_TAB_ID, PLAIN_TAB_ID]}
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={setActiveTabId}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={noop}
            onNewBrowserTab={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </div>
      </div>
    </DndContext>
  )
}

export const tabStrip = defineFixture({
  width: 680,
  setup: setupStore,
  render: () => <ParentSessionTabBar />
})

export const hoverCardOpen = defineFixture({
  width: 680,
  setup: setupStore,
  render: () => <ParentSessionTabBar />,
  interact: async (frame) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    const boundTab = frame.querySelector<HTMLElement>(
      `[data-testid="sortable-tab"][data-tab-id="${BOUND_TAB_ID}"]`
    )
    boundTab?.focus()
    await new Promise(requestAnimationFrame)
    if (!document.querySelector('[data-tab-hover-card]')) {
      throw new Error('Bound terminal tab should open its parent-session hover card on focus')
    }
  }
})
