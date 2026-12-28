import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import TabBar from './TabBar'

const SCOUT: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-bot-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'scout-home',
  createdAt: 0,
  updatedAt: 0
}

const HELPER: Bot = {
  ...SCOUT,
  id: 'bot-helper',
  name: 'Helper',
  folder: 'helper',
  folderWorkspaceId: 'fw-bot-helper',
  chatSessionId: 'helper-home'
}

const THREAD_NEW = 'bot-group-thread-new-1'
const THREAD_TITLED = 'bot-group-thread-titled-2'

const GROUP: BotGroup = {
  id: 'group-ops',
  name: 'Ops Crew',
  hostId: 'local',
  revision: 1,
  folder: 'group-ops',
  folderWorkspaceId: 'fw-group-ops',
  createdAt: 0,
  replyMode: { kind: 'all' },
  members: [
    { botId: SCOUT.id, sessionId: 'bot-group-member-scout-main' },
    { botId: HELPER.id, sessionId: 'bot-group-member-helper-main' }
  ],
  threads: [
    {
      id: THREAD_NEW,
      createdAt: 1,
      members: [
        { botId: SCOUT.id, sessionId: 'bot-group-member-scout-t1' },
        { botId: HELPER.id, sessionId: 'bot-group-member-helper-t1' }
      ]
    },
    {
      id: THREAD_TITLED,
      title: 'Deploy staging fix',
      createdAt: 2,
      members: [
        { botId: SCOUT.id, sessionId: 'bot-group-member-scout-t2' },
        { botId: HELPER.id, sessionId: 'bot-group-member-helper-t2' }
      ]
    }
  ]
}

const WORKSPACE_ID = folderWorkspaceKey(GROUP.folderWorkspaceId)
const GROUP_ID = 'bot-group-tab-group'
const noop = (): void => {}

function roomTab(id: string, entityId: string, sortOrder: number): Tab {
  return {
    id,
    entityId,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'room',
    // Host-opened room tabs arrive with an empty label and derive live labels from the group catalog.
    label: '',
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: sortOrder
  }
}

const ROOM_TABS: Tab[] = [
  roomTab('tab-main', GROUP.id, 0),
  roomTab('tab-new-thread', THREAD_NEW, 1),
  roomTab('tab-titled-thread', THREAD_TITLED, 2)
]

function BotGroupRoomsFixture(): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState(ROOM_TABS[0]!.id)
  return (
    <DndContext>
      <div data-shell-card="">
        <div data-tab-group-strip-id={GROUP_ID} className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[]}
            tabBarOrder={ROOM_TABS.map((tab) => tab.id)}
            activeTabId={activeTabId}
            activeTabType="agent-session"
            worktreeId={WORKSPACE_ID}
            groupId={GROUP_ID}
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={setActiveTabId}
            onActivateAgentSession={setActiveTabId}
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

const STORE = {
  workspaceSessionReady: true,
  activeWorktreeId: WORKSPACE_ID,
  activeGroupIdByWorktree: { [WORKSPACE_ID]: GROUP_ID },
  unifiedTabsByWorktree: { [WORKSPACE_ID]: ROOM_TABS }
}

const setup = (): void => {
  stubBots([SCOUT, HELPER], undefined, {
    results: { 'bots.groups.list': { groups: [GROUP] } }
  })
  publishBotGroups([GROUP], 'local')
}

export const syncedMobileTopics = defineFixture({
  width: 720,
  store: STORE,
  setup,
  render: () => <BotGroupRoomsFixture />
})
