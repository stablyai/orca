import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import TabBar from './TabBar'

const bots: Bot[] = [
  {
    id: 'billing-dev',
    name: 'Billing Dev',
    hostId: 'local',
    folder: 'billing-dev',
    folderWorkspaceId: 'fw-billing-dev',
    agent: 'claude',
    avatar: mascotAvatar('K2'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'billing-dev-chat',
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'qa-bot',
    name: 'QA Specialist',
    hostId: 'local',
    folder: 'qa-bot',
    folderWorkspaceId: 'fw-qa-bot',
    agent: 'codex',
    avatar: mascotAvatar('H1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'qa-bot-chat',
    createdAt: 1,
    updatedAt: 1
  }
]

const GROUP_WORKSPACE_ID = 'fw-billing-crew'
const WORKSPACE_ID = folderWorkspaceKey(GROUP_WORKSPACE_ID)
const TAB_GROUP_ID = 'bot-group-main-tabs'
const ORIGINAL_ROOM_ID = 'group-billing-crew'
const THREAD_V2_ID = 'bot-group-thread-v2'
const THREAD_HOTFIX_ID = 'bot-group-thread-hotfix'
const noop = (): void => {}

function makeGroup(mainThreadId?: string): BotGroup {
  return {
    id: ORIGINAL_ROOM_ID,
    name: 'Billing Crew',
    hostId: 'local',
    revision: 1,
    folder: 'billing-crew',
    folderWorkspaceId: GROUP_WORKSPACE_ID,
    createdAt: 1,
    members: [
      { botId: 'billing-dev', sessionId: 'bot-group-member-1' },
      { botId: 'qa-bot', sessionId: 'bot-group-member-2' }
    ],
    threads: [
      {
        id: THREAD_V2_ID,
        createdAt: 2,
        title: 'v2 Invoice Rollout',
        members: [
          { botId: 'billing-dev', sessionId: 'bot-group-member-3' },
          { botId: 'qa-bot', sessionId: 'bot-group-member-4' }
        ]
      },
      {
        id: THREAD_HOTFIX_ID,
        createdAt: 3,
        title: 'Tax Rounding Hotfix',
        members: [
          { botId: 'billing-dev', sessionId: 'bot-group-member-5' },
          { botId: 'qa-bot', sessionId: 'bot-group-member-6' }
        ]
      }
    ],
    ...(mainThreadId ? { mainThreadId } : {}),
    replyMode: { kind: 'mentions' }
  }
}

function roomTab(
  id: string,
  entityId: string,
  label: string,
  index: number
): Tab & { contentType: 'room' } {
  return {
    id,
    entityId,
    groupId: TAB_GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'room',
    label,
    customLabel: null,
    color: null,
    sortOrder: index,
    createdAt: index,
    isPinned: false
  }
}

const ROOM_TABS: (Tab & { contentType: 'room' })[] = [
  roomTab('tab-orig', ORIGINAL_ROOM_ID, 'Billing Crew', 0),
  roomTab('tab-v2', THREAD_V2_ID, 'v2 Invoice Rollout', 1),
  roomTab('tab-hotfix', THREAD_HOTFIX_ID, 'Tax Rounding Hotfix', 2)
]

function BotGroupTabsFixture({
  initialActiveTabId,
  tall = false
}: {
  initialActiveTabId: string
  tall?: boolean
}): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState(initialActiveTabId)
  return (
    <DndContext>
      <div className={tall ? 'h-[380px] bg-background' : 'bg-background'}>
        <div className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[]}
            tabBarOrder={ROOM_TABS.map((tab) => tab.id)}
            activeTabId={activeTabId}
            activeTabType="agent-session"
            worktreeId={WORKSPACE_ID}
            groupId={TAB_GROUP_ID}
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
  activeGroupIdByWorktree: { [WORKSPACE_ID]: TAB_GROUP_ID },
  unifiedTabsByWorktree: { [WORKSPACE_ID]: ROOM_TABS }
}

function setupWithMain(mainThreadId?: string): () => void {
  return () => {
    const group = makeGroup(mainThreadId)
    stubBots(bots, undefined, {
      results: { 'bots.groups.list': { groups: [group] } }
    })
    publishBotGroups([group])
  }
}

function openTabMenu(tabId: string) {
  return (frame: HTMLElement): void => {
    const tab = frame.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`)
    if (!tab) {
      return
    }
    const rect = tab.getBoundingClientRect()
    tab.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2)
      })
    )
  }
}

export const originalMain = defineFixture({
  width: 680,
  store: STORE,
  setup: setupWithMain(undefined),
  render: () => <BotGroupTabsFixture initialActiveTabId="tab-v2" />
})

export const threadMarkedMain = defineFixture({
  width: 680,
  store: STORE,
  setup: setupWithMain(THREAD_V2_ID),
  render: () => <BotGroupTabsFixture initialActiveTabId="tab-v2" />
})

export const contextMenuSetMain = defineFixture({
  width: 680,
  store: STORE,
  setup: setupWithMain(undefined),
  interact: openTabMenu('tab-v2'),
  render: () => <BotGroupTabsFixture initialActiveTabId="tab-v2" tall />
})

export const contextMenuCurrentMain = defineFixture({
  width: 680,
  store: STORE,
  setup: setupWithMain(THREAD_V2_ID),
  interact: openTabMenu('tab-v2'),
  render: () => <BotGroupTabsFixture initialActiveTabId="tab-v2" tall />
})
