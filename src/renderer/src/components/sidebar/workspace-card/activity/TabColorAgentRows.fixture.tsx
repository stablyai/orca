import { DndContext } from '@dnd-kit/core'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import TabBar from '../../../tab-bar/TabBar'
import WorktreeCardAgents from './WorktreeCardAgents'
import {
  clearWorktreeAgentExpansionStateForTests,
  seedWorktreeAgentExpansionStateForTests
} from './worktree-card-agents-expansion-state'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'

const now = Date.now()
const WORKSPACE_ID = 'tab-color-workspace'
const noop = (): void => {}
const tabs: TerminalTab[] = [
  { id: 'tab-red', title: 'Review the release notes', color: '#ef4444' },
  { id: 'tab-blue', title: 'Fix the flaky upload test', color: '#3b82f6' },
  { id: 'tab-plain', title: 'Draft the migration plan', color: null }
].map((tab, index) => ({
  ...tab,
  worktreeId: WORKSPACE_ID,
  ptyId: null,
  customTitle: null,
  sortOrder: index,
  createdAt: now - index,
  launchAgent: 'claude'
}))
const entries: [string, AgentStatusEntry][] = tabs.map((tab, index) => {
  const paneKey = makePaneKey(tab.id, `0000000${index}-0000-4000-8000-000000000000`)
  return [
    paneKey,
    {
      paneKey,
      worktreeId: WORKSPACE_ID,
      tabId: tab.id,
      agentType: 'claude',
      state: index === 1 ? 'done' : 'working',
      prompt: tab.title,
      updatedAt: now,
      stateStartedAt: now,
      stateHistory: []
    }
  ]
})

function TabColorAgentRows(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <DndContext>
        <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border bg-tab-bar">
          <TabBar
            tabs={tabs}
            activeTabId="tab-red"
            activeTabType="terminal"
            worktreeId={WORKSPACE_ID}
            groupId="tab-color-group"
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={noop}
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
      </DndContext>
      <div className="w-[320px] bg-sidebar p-2 text-sidebar-foreground">
        <WorktreeCardAgents worktreeId={WORKSPACE_ID} />
      </div>
    </div>
  )
}

const baseStore = {
  tabsByWorktree: { [WORKSPACE_ID]: tabs },
  agentStatusByPaneKey: acceptedAgentStatuses(entries)
}

export const compact = defineFixture({
  width: 900,
  store: { ...baseStore, agentActivityDisplayMode: 'compact' },
  setup: () => {
    clearWorktreeAgentExpansionStateForTests()
    seedWorktreeAgentExpansionStateForTests(WORKSPACE_ID, {
      expandedLineageParents: new Set(),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: true
    })
  },
  render: () => <TabColorAgentRows />
})

export const full = defineFixture({
  width: 900,
  store: { ...baseStore, agentActivityDisplayMode: 'full' },
  setup: () => {
    clearWorktreeAgentExpansionStateForTests()
  },
  render: () => <TabColorAgentRows />
})
