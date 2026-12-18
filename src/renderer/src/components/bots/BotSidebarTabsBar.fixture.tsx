import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  DEFAULT_BOT_SIDEBAR_TABS,
  type BotSidebarTabsState
} from '../../../../shared/bots/bot-sidebar-tabs'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSplit } from '../sidebar/SidebarBotsSplit'
import { SidebarBotsSection } from './SidebarBotsSection'
import { BotSidebarTabDialog } from './BotSidebarTabDialog'
import { BotSidebarManageTabsDialog } from './BotSidebarManageTabsDialog'

function makeBot(id: string, name: string, mascot: BotMascotId, order: number): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order,
    createdAt: 1,
    updatedAt: 1
  }
}

const BOTS: Bot[] = [
  makeBot('chief', 'Chief', 'D1', 0),
  makeBot('coder', 'Frontend Eng', 'K2', 1),
  makeBot('reviewer', 'PR Reviewer', 'H1', 2),
  makeBot('writer', 'Docs Writer', 'F1', 3),
  makeBot('ops', 'Server Ops', 'H2', 4),
  makeBot('daily', 'Daily Helper', 'M1', 5)
]

const TABS: BotSidebarTabsState = {
  activeTabId: 'dev',
  tabs: [
    { id: 'dev', name: 'Dev', entryKeys: ['local/chief', 'local/coder', 'local/reviewer'] },
    { id: 'content', name: 'Content', entryKeys: ['local/writer'] },
    { id: 'ops', name: 'Ops', entryKeys: ['local/chief', 'local/ops'] },
    { id: 'empty', name: 'Archive', entryKeys: [] }
  ]
}

function makeStore(botSidebarTabs: BotSidebarTabsState) {
  return {
    settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' as const },
    sidebarBotsHeight: 4000,
    collapsedGroups: new Set<string>(),
    botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
    botSidebarTabs,
    folderWorkspaces: BOTS.map((owner) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/home/me/.orca/bots/${owner.folder}`,
        isUnread: owner.id === 'writer' || owner.id === 'chief'
      })
    )
  }
}

function SidebarFrame(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div
        className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: 380 }}
      >
        <SidebarBotsSplit projectsCollapsed>
          <SidebarBotsSection onOpenBot={() => {}} />
        </SidebarBotsSplit>
      </div>
    </ConfirmationDialogProvider>
  )
}

/** Before state with no custom tabs: sidebar looks identical to baseline flat list. */
export const beforeNoTabs = defineFixture({
  width: 300,
  store: makeStore(DEFAULT_BOT_SIDEBAR_TABS),
  setup: () => stubBots(BOTS),
  render: () => <SidebarFrame />
})

/** Active custom tab filtering multi-membership bots, with unread indicator on inactive Content tab. */
export const activeCustomTab = defineFixture({
  width: 300,
  store: makeStore(TABS),
  setup: () => stubBots(BOTS),
  render: () => <SidebarFrame />
})

/** Narrow minimum sidebar width with horizontal scrolling tab strip and pinned All + overflow button. */
export const minimumWidthTabs = defineFixture({
  width: 252,
  store: makeStore({ ...TABS, activeTabId: null }),
  setup: () => stubBots(BOTS),
  render: () => <SidebarFrame />
})

/** Overflow dropdown opened on a narrow sidebar, showing all tabs, counts and status marks. */
export const overflowMenuOpen = defineFixture({
  width: 252,
  store: makeStore({ ...TABS, activeTabId: 'dev' }),
  setup: () => stubBots(BOTS),
  render: () => <SidebarFrame />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    const trigger = frame.querySelector<HTMLButtonElement>('[data-bot-sidebar-tabs-overflow]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
})

/** Empty custom tab showing direct Add bots and Show all recovery actions. */
export const emptyCustomTab = defineFixture({
  width: 300,
  store: makeStore({ ...TABS, activeTabId: 'empty' }),
  setup: () => stubBots(BOTS),
  render: () => <SidebarFrame />
})

/** Edit tab dialog with multi-select picker for bots and group chats. */
export const editTabDialog = defineFixture({
  width: 520,
  store: makeStore(TABS),
  setup: () => stubBots(BOTS),
  render: () => (
    <div style={{ height: 480 }}>
      <BotSidebarTabDialog
        target={{ mode: 'edit', tab: TABS.tabs[0]! }}
        onDeleteTab={() => {}}
        onClose={() => {}}
      />
    </div>
  )
})

/** Manage tabs dialog with vertical drag-to-reorder and quick up/down controls. */
export const manageTabsDialog = defineFixture({
  width: 520,
  store: makeStore(TABS),
  setup: () => stubBots(BOTS),
  render: () => (
    <div style={{ height: 440 }}>
      <BotSidebarManageTabsDialog
        tabs={TABS.tabs}
        metaByTabId={
          new Map([
            ['dev', { count: 3, signal: null }],
            ['content', { count: 1, signal: 'unread' }],
            ['ops', { count: 2, signal: 'unread' }],
            ['empty', { count: 0, signal: null }]
          ])
        }
        canCreateTab
        onReorderTab={() => {}}
        onEditTab={() => {}}
        onDeleteTab={() => {}}
        onCreateTab={() => {}}
        onClose={() => {}}
      />
    </div>
  )
})
