import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogContext } from '../../dismiss/confirmation/confirmation-dialog-context'
import { renderTabBarItems } from '../model/tab-bar-item-surface'
import { buildTabBarClusterRows } from '../model/tab-bar-cluster-rows'
import { TabStripTooltipProvider } from './TabStripTooltipProvider'
import type { TabBarItem } from '../model/tab-bar-item-model'
import type { TabBarItemActions } from '../model/use-tab-bar-item-actions'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'

const WORKTREE = 'repo-1::/repos/orca'

const BLUE: TabCluster = { id: 'cluster-blue', name: 'Release prep', color: '#3b82f6' }
const GREEN: TabCluster = { id: 'cluster-green', name: 'Review', color: '#22c55e' }
const COLLAPSED: TabCluster = { ...GREEN, collapsed: true }

type Chat = {
  id: string
  title: string
  cluster?: TabCluster
}

const CHATS: Chat[] = [
  { id: 'plan', title: 'Plan the migration' },
  { id: 'release-a', title: 'Cut the release branch', cluster: BLUE },
  { id: 'release-b', title: 'Verify the changelog', cluster: BLUE },
  { id: 'release-c', title: 'Tag the build', cluster: BLUE },
  { id: 'review-a', title: 'Review the diff', cluster: GREEN },
  { id: 'review-b', title: 'Address review notes', cluster: GREEN },
  { id: 'notes', title: 'Scratch notes' }
]

function chatTab(chat: Chat): Tab & { contentType: 'agent-session' } {
  return {
    id: `tab-${chat.id}`,
    entityId: chat.id,
    groupId: 'group',
    worktreeId: WORKTREE,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: chat.title,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    agentSessionAgent: 'claude',
    ...(chat.cluster ? { cluster: chat.cluster } : {})
  }
}

function item(chat: Chat): TabBarItem {
  return {
    type: 'agent-session',
    id: `tab-${chat.id}`,
    unifiedTabId: `tab-${chat.id}`,
    isPinned: false,
    cluster: chat.cluster,
    data: chatTab(chat)
  }
}

const noop = (): void => {}
const decline = async (): Promise<boolean> => false
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a static strip never activates, closes or renames a tab.
const actions = new Proxy({}, { get: () => noop }) as TabBarItemActions

function Strip({
  chats,
  activeId,
  width
}: {
  chats: Chat[]
  activeId?: string
  width?: number
}): React.JSX.Element {
  const items = chats.map(item)
  const rows = buildTabBarClusterRows(items, activeId === undefined ? null : `tab-${activeId}`)
  const activeItem = activeId === undefined ? undefined : `tab-${activeId}`
  return (
    <DndContext>
      <TabStripTooltipProvider>
        <div
          className="flex h-8 items-stretch overflow-hidden bg-card"
          style={width === undefined ? undefined : { width }}
        >
          {renderTabBarItems({
            items: rows.items,
            segments: [{ kind: 'tabs', start: 0, end: rows.items.length }],
            props: {
              worktreeId: WORKTREE,
              activeTabId: activeItem ?? null,
              activeFileId: null,
              activeBrowserTabId: null,
              activeSimulatorTabId: null,
              activeTabType: activeItem ? 'agent-session' : undefined,
              expandedPaneByTabId: {},
              onCloseSplitPane: undefined
            },
            runtime: {
              resolvedGroupId: 'group',
              generatedTabTitlesEnabled: false,
              unifiedTabByVisibleId: new Map(),
              tabAgentTypesByTabId: {},
              nativeChatTabWideFallbackUnsafeTabsById: {},
              nativeChatTranscriptIsLocalReadable: false,
              managedBrowserCreationEnabled: false,
              statusByRelativePath: new Map()
            },
            actions,
            dropIndicatorByVisibleId: new Map(),
            clusterHeadByAnchorTabId: rows.headByAnchorTabId,
            includeTopTabBorder: true,
            activeClientHostedBrowserRowId: null
          })}
        </div>
      </TabStripTooltipProvider>
    </DndContext>
  )
}

const store = {
  unifiedTabsByWorktree: { [WORKTREE]: CHATS.map(chatTab) }
}

function fixture(chats: Chat[], extras?: { activeId?: string; width?: number }) {
  return defineFixture({
    width: 900,
    store,
    render: () => (
      <ConfirmationDialogContext.Provider value={decline}>
        <div className="space-y-2 p-2">
          <Strip chats={chats} activeId={extras?.activeId} width={extras?.width} />
        </div>
      </ConfirmationDialogContext.Provider>
    )
  })
}

export const expanded = fixture(CHATS, { activeId: 'release-b' })
export const collapsed = fixture([
  { ...CHATS[0]! },
  { ...CHATS[1]!, cluster: COLLAPSED },
  { ...CHATS[2]!, cluster: COLLAPSED },
  { ...CHATS[3]!, cluster: COLLAPSED },
  { ...CHATS[6]! }
])
export const activeInsideCollapsed = fixture(
  [
    { ...CHATS[0]! },
    { ...CHATS[4]!, cluster: COLLAPSED },
    { ...CHATS[5]!, cluster: COLLAPSED },
    { ...CHATS[6]! }
  ],
  { activeId: 'review-a' }
)
export const singleMember = fixture([
  { ...CHATS[0]! },
  { ...CHATS[1]!, cluster: { ...BLUE, name: 'Solo' } },
  { ...CHATS[6]! }
])
export const narrow = fixture(CHATS, { activeId: 'release-c', width: 240 })
