import { useEffect, useRef } from 'react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SortableTabContextMenu } from './SortableTabContextMenu'

const noop = (): void => {}
const WORKTREE_ID = 'wt-1'
const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

/** A CLI tab whose pane runs a forkable agent, so the menu offers "Resume in New Terminal". */
const runningCliTab = {
  activeWorktreeId: WORKTREE_ID,
  tabsByWorktree: { [WORKTREE_ID]: [makeTab({ id: TAB_ID, worktreeId: WORKTREE_ID })] },
  terminalLayoutsByTabId: {
    [TAB_ID]: {
      root: { type: 'leaf' as const, leafId: LEAF_ID },
      activeLeafId: LEAF_ID,
      expandedLeafId: null
    }
  },
  agentStatusByPaneKey: acceptedAgentStatuses([
    [
      PANE_KEY,
      {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        agentType: 'claude',
        state: 'working' as const,
        prompt: 'Review the diff',
        updatedAt: 1_800_000_000_000,
        stateStartedAt: 1_800_000_000_000,
        stateHistory: [],
        providerSession: { key: 'session_id' as const, id: 'session-1' }
      }
    ]
  ])
}

function MenuFixture({
  tabId = TAB_ID,
  worktreeId = WORKTREE_ID
}: {
  tabId?: string
  worktreeId?: string
}): React.JSX.Element {
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    trigger.current?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 16, clientY: 8 })
    )
  }, [])
  return (
    <div className="relative h-[420px] overflow-hidden bg-background">
      <FixtureCodeBackdrop />
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button ref={trigger}>Tab</button>
        </ContextMenuTrigger>
        <SortableTabContextMenu
          open
          tab={{ id: tabId, worktreeId, color: null }}
          unifiedTabId={tabId}
          groupId="group-1"
          isActive
          tabCount={3}
          hasTabsToRight
          hasTabsToLeft={false}
          isPinned={false}
          onActivate={noop}
          onClose={noop}
          onCloseOthers={noop}
          onCloseToRight={noop}
          onCloseToLeft={noop}
          onRenameOpen={noop}
          onSetTabColor={noop}
          onTogglePin={noop}
        />
      </ContextMenu>
    </div>
  )
}

export const open = defineFixture({
  width: 360,
  render: () => <MenuFixture />
})

export const cliSession = defineFixture({
  width: 360,
  store: runningCliTab,
  render: () => <MenuFixture />
})
