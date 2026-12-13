import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import TabBar from '../TabBar'
import { RecentTabSwitcherOverlay } from './RecentTabSwitcherOverlay'
import type { RecentTabSwitcherItem } from './recent-tab-switching'

const WORKSPACE_ID = 'switch-tab-fixture'
const GROUP_ID = 'switch-tab-group'
const noop = (): void => {}

type MockTabSeed = {
  id: string
  label: string
  contentType: Tab['contentType']
  isDirty?: boolean
}

const MOCK_TABS: MockTabSeed[] = [
  { id: 'tab-1', label: 'Discord', contentType: 'browser' },
  { id: 'tab-2', label: 'Home', contentType: 'agent-session' },
  { id: 'tab-3', label: 'Debug bot not replying on Slack', contentType: 'agent-session' },
  { id: 'tab-4', label: 'AskUserQuestion tool', contentType: 'terminal' },
  { id: 'tab-5', label: 'Terminal 2', contentType: 'terminal' },
  { id: 'tab-6', label: 'New Connectors: Teams, Discord & Lark/Feishu', contentType: 'browser' },
  { id: 'tab-7', label: 'TabBar.tsx', contentType: 'editor', isDirty: true },
  { id: 'tab-8', label: 'TabBarSwitchButton.tsx', contentType: 'editor', isDirty: true },
  { id: 'tab-9', label: 'RecentTabSwitcherOverlay.tsx', contentType: 'editor' },
  { id: 'tab-10', label: 'Diff: PR #64947', contentType: 'diff' },
  { id: 'tab-11', label: 'Git Graph', contentType: 'git-graph' },
  { id: 'tab-12', label: 'main.css', contentType: 'editor' },
  { id: 'tab-13', label: 'ipc-tab-switch.ts', contentType: 'editor' },
  { id: 'tab-14', label: 'Linear — Item 2059', contentType: 'browser' },
  { id: 'tab-15', label: 'Fix tab bar focus ring', contentType: 'agent-session' },
  { id: 'tab-16', label: 'Terminal 3 (vite dev)', contentType: 'terminal' },
  { id: 'tab-17', label: 'definitions-core-2.ts', contentType: 'editor' },
  { id: 'tab-18', label: 'GeneralPane.tsx', contentType: 'editor' },
  { id: 'tab-19', label: 'RecentTabOrderControl.tsx', contentType: 'editor' },
  { id: 'tab-20', label: 'Figma — Tab Bar Spec', contentType: 'browser' },
  { id: 'tab-21', label: 'Review mobile tab swipe', contentType: 'agent-session' },
  { id: 'tab-22', label: 'Terminal 4 (tests)', contentType: 'terminal' },
  { id: 'tab-23', label: 'Diff: E-prime tokens', contentType: 'diff' },
  { id: 'tab-24', label: 'STYLEGUIDE.md', contentType: 'editor' },
  { id: 'tab-25', label: 'AGENTS.md', contentType: 'editor' }
]

function buildStoreSeed(count: number) {
  const slice = MOCK_TABS.slice(0, count)
  const unifiedTabs: Tab[] = slice.map((item, index) => ({
    id: item.id,
    entityId: `${item.id}-entity`,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: item.contentType,
    label: item.label,
    customLabel: null,
    color: null,
    sortOrder: index,
    createdAt: 0
  }))
  const tabOrder = unifiedTabs.map((t) => t.id)
  const group: TabGroup = {
    id: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    activeTabId: unifiedTabs[0].id,
    tabOrder,
    recentTabIds: tabOrder.toReversed()
  }
  const terminalTabs: TerminalTab[] = slice
    .filter((item) => item.contentType === 'terminal')
    .map((item, index) => ({
      id: `${item.id}-entity`,
      worktreeId: WORKSPACE_ID,
      ptyId: null,
      title: item.label,
      customTitle: null,
      color: null,
      sortOrder: index,
      createdAt: 0
    }))

  const openFiles = slice
    .filter(
      (item) =>
        item.contentType === 'editor' ||
        item.contentType === 'diff' ||
        item.contentType === 'git-graph'
    )
    .map((item) => ({
      id: `${item.id}-entity`,
      worktreeId: WORKSPACE_ID,
      filePath: `/mock/${item.label}`,
      relativePath: item.label,
      language: 'typescript',
      isDirty: Boolean(item.isDirty),
      mode: item.contentType === 'diff' ? ('diff' as const) : ('edit' as const)
    }))

  return {
    activeWorktreeId: WORKSPACE_ID,
    activeGroupIdByWorktree: { [WORKSPACE_ID]: GROUP_ID },
    groupsByWorktree: { [WORKSPACE_ID]: [group] },
    unifiedTabsByWorktree: { [WORKSPACE_ID]: unifiedTabs },
    tabsByWorktree: { [WORKSPACE_ID]: terminalTabs },
    openFiles
  }
}

function buildOverlayItems(count: number): RecentTabSwitcherItem[] {
  return MOCK_TABS.slice(0, count).map((item) => ({
    key: item.id,
    tabId: item.id,
    id: `${item.id}-entity`,
    type:
      item.contentType === 'terminal' ||
      item.contentType === 'browser' ||
      item.contentType === 'agent-session'
        ? item.contentType
        : 'editor',
    label: item.label,
    contentType: item.contentType,
    isDirty: Boolean(item.isDirty)
  }))
}

function TabBarSwitchDemo({ count }: { count: number }): React.JSX.Element {
  const terminalTabs: TerminalTab[] = MOCK_TABS.slice(0, Math.min(count, 6)).map((item, index) => ({
    id: `${item.id}-entity`,
    worktreeId: WORKSPACE_ID,
    ptyId: null,
    title: item.label,
    customTitle: null,
    color: null,
    sortOrder: index,
    createdAt: 0
  }))

  return (
    <DndContext>
      <div className="h-[460px] bg-background">
        <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border bg-tab-bar">
          <TabBar
            tabs={terminalTabs}
            activeTabId={terminalTabs[0].id}
            activeTabType="terminal"
            worktreeId={WORKSPACE_ID}
            groupId={GROUP_ID}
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
      </div>
    </DndContext>
  )
}

async function waitForListbox(): Promise<HTMLElement> {
  for (let i = 0; i < 40; i++) {
    const el = document.querySelector<HTMLElement>('[role="listbox"]')
    if (el) {
      return el
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('Timed out waiting for Switch Tab popover listbox')
}

export const popoverSixTabs = defineFixture({
  width: 720,
  store: buildStoreSeed(6),
  render: () => <TabBarSwitchDemo count={6} />,
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('[data-testid="tab-bar-switch-button"]')
    trigger?.click()
    await waitForListbox()
  }
})

export const popoverManyTabs = defineFixture({
  width: 720,
  store: buildStoreSeed(25),
  render: () => <TabBarSwitchDemo count={25} />,
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('[data-testid="tab-bar-switch-button"]')
    trigger?.click()
    const listbox = await waitForListbox()
    listbox.scrollTop = 180
    const scrollbarWidth = getComputedStyle(listbox).scrollbarWidth
    if (scrollbarWidth !== 'none') {
      throw new Error(`Expected hidden scrollbar, got scrollbarWidth=${scrollbarWidth}`)
    }
    if (listbox.scrollTop <= 0) {
      throw new Error('Expected many-tab listbox to scroll smoothly')
    }
  }
})

export const overlayUpgraded = defineFixture({
  width: 640,
  render: () => (
    <div className="h-[440px] bg-background">
      <RecentTabSwitcherOverlay
        items={buildOverlayItems(25)}
        selectedIndex={1}
        activeKey="tab-1"
        onSelectIndex={noop}
        onCommitIndex={noop}
        onCancel={noop}
      />
    </div>
  )
})
