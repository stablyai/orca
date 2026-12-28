import { useState } from 'react'
import { Activity, Files, GitBranch, ListChecks, Lock, Plug, SquareStack } from 'lucide-react'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { CheckStatus } from '../../../../shared/github/pull-requests/pull-request-types'
import type { ActivityBarItem } from './activity-bar/activity-bar-buttons'
import { getTopActivityBarLayout } from './activity-bar/activity-bar-overflow'
import { getPluginPanelActivityItems } from './plugin-panels/plugin-panel-activity-items'
import { getVisibleRightSidebarActivityItems } from './activity-bar/right-sidebar-activity-visibility'
import { useMeasuredWidth } from './layout/right-sidebar-measured-width'
import {
  RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING,
  RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING
} from './layout/right-sidebar-titlebar-drag-regions'
import { RightSidebarTopActivityBar } from './activity-bar/right-sidebar-top-activity-bar'

const BOT_PAGE_ITEMS: ActivityBarItem[] = [
  {
    id: 'bot-activity',
    icon: Activity,
    title: 'Activity',
    shortcut: '',
    botOnly: true,
    labeledTab: true
  },
  {
    id: 'bot-connectors',
    icon: Plug,
    title: 'Connectors',
    shortcut: '',
    botPageOnly: true,
    labeledTab: true
  },
  { id: 'explorer', icon: Files, title: 'Files', shortcut: '', onBotPage: true, labeledTab: true }
]

// Measures its strip and opens the tab you pick, as the sidebar does, so More can be used.
function BotPageBar({
  width,
  activeTab: initialTab,
  items = BOT_PAGE_ITEMS,
  checksStatus = null,
  windowChrome = false
}: {
  width: number
  activeTab: ActiveRightSidebarTab
  items?: ActivityBarItem[]
  checksStatus?: CheckStatus | null
  /** Windows/Linux custom titlebar: the tabs open the panel card instead of sharing the titlebar. */
  windowChrome?: boolean
}): React.JSX.Element {
  const [activeTab, setActiveTab] = useState(initialTab)
  const [stripWidth, setStripWidth] = useState<number | null>(null)
  const stripRef = useMeasuredWidth(setStripWidth)
  const barProps = {
    hasDesktopWindowChrome: windowChrome,
    topActivityStripRef: stripRef,
    topActivityLayout: getTopActivityBarLayout(
      items,
      stripWidth,
      activeTab,
      windowChrome
        ? RIGHT_SIDEBAR_WINDOWS_TOP_ACTIVITY_STRIP_PADDING
        : RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING
    ),
    effectiveTab: activeTab,
    onSelectTab: setActiveTab,
    checksStatus,
    closeButton: (
      <button type="button" className="sidebar-toggle mr-1" aria-label="Toggle right sidebar">
        <SidebarToggleIcon side="right" size={16} />
      </button>
    ),
    activityBarPosition: 'top' as const,
    onChangeActivityBarPosition: () => {},
    arrangementItems: items
  }
  return (
    <div className="bg-app-canvas text-foreground" style={{ width }}>
      <RightSidebarTopActivityBar {...barProps} />
      <div className="ml-pane-card-gap h-24 rounded-l-md border-y border-l border-[color-mix(in_srgb,var(--sidebar-border)_50%,var(--app-canvas))] dark:border-transparent bg-sidebar">
        {windowChrome ? <RightSidebarTopActivityBar {...barProps} placement="card" /> : null}
      </div>
    </div>
  )
}

export const connectorsOpen = defineFixture({
  width: 440,
  render: () => <BotPageBar width={400} activeTab="bot-connectors" />
})

export const activityOpenWithCount = defineFixture({
  width: 440,
  render: () => (
    <BotPageBar
      width={400}
      activeTab="bot-activity"
      items={BOT_PAGE_ITEMS.map((item) =>
        item.id === 'bot-activity' ? { ...item, count: 2, countLabel: '2 need you' } : item
      )}
    />
  )
})

export const desktopWindowChrome = defineFixture({
  width: 440,
  render: () => <BotPageBar width={400} activeTab="bot-connectors" windowChrome />
})

export const narrowest = defineFixture({
  width: 260,
  render: () => <BotPageBar width={220} activeTab="bot-connectors" />
})

// A closed tab drops its title at this width, so its count is a badge on the icon, fully inside the bar.
const withActivityCount = (count: number) =>
  BOT_PAGE_ITEMS.map((item) =>
    item.id === 'bot-activity' ? { ...item, count, countLabel: `${count} need you` } : item
  )

export const narrowestWithClosedCount = defineFixture({
  width: 260,
  render: () => <BotPageBar width={220} activeTab="bot-connectors" items={withActivityCount(3)} />
})

export const narrowestWithClosedTwoDigitCount = defineFixture({
  width: 260,
  render: () => <BotPageBar width={220} activeTab="bot-connectors" items={withActivityCount(12)} />
})

// Runs the bot page's real filter over an installed plugin panel, as the sidebar does.
const BOT_PAGE_ITEMS_WITH_PLUGIN = getVisibleRightSidebarActivityItems(
  [
    ...BOT_PAGE_ITEMS,
    ...getPluginPanelActivityItems([
      {
        id: 'panel',
        title: 'Notes',
        icon: 'book',
        tabKey: 'plugin:samples.notes/panel',
        pluginKey: 'samples.notes',
        pluginName: 'Notes'
      }
    ]).map((item) => ({ ...item, labeledTab: true }))
  ],
  { isFolder: true, isFolderWorkspace: true, hasRemoteHost: false, isBot: true }
)

export const withPluginPanel = defineFixture({
  width: 440,
  render: () => (
    <BotPageBar width={400} activeTab="bot-activity" items={BOT_PAGE_ITEMS_WITH_PLUGIN} />
  )
})

const PROJECT_BOT_PAGE_ITEMS = getVisibleRightSidebarActivityItems(
  [
    ...BOT_PAGE_ITEMS.map((item) =>
      item.id === 'bot-activity'
        ? { ...item, title: 'Home', count: 2, countLabel: '2 need you' }
        : item
    ),
    {
      id: 'bot-chats',
      icon: Activity,
      title: 'Chats',
      shortcut: '',
      botPageOnly: true,
      labeledTab: true
    },
    {
      id: 'source-control',
      icon: GitBranch,
      title: 'Changes',
      shortcut: '',
      gitOnly: true,
      labeledTab: true
    },
    {
      id: 'ports',
      icon: Plug,
      title: 'Ports',
      shortcut: '',
      remoteHostOnly: true,
      labeledTab: true
    }
  ],
  {
    isFolder: true,
    isFolderWorkspace: true,
    hasRemoteHost: true,
    isBot: true,
    isProjectBotPage: true,
    isProjectBotHome: true,
    projectBotTargetIsGit: true
  }
)

export const projectBotPage = defineFixture({
  width: 520,
  render: () => <BotPageBar width={480} activeTab="source-control" items={PROJECT_BOT_PAGE_ITEMS} />
})

export const pluginPanelOpen = defineFixture({
  width: 440,
  render: () => (
    <BotPageBar
      width={400}
      activeTab="plugin:samples.notes/panel"
      items={BOT_PAGE_ITEMS_WITH_PLUGIN}
    />
  )
})

export const narrowWithPluginPanel = defineFixture({
  width: 260,
  render: () => (
    <BotPageBar width={220} activeTab="bot-activity" items={BOT_PAGE_ITEMS_WITH_PLUGIN} />
  )
})

// The default 350px right sidebar: only the plugin tab drops its title.
export const defaultWidthWithPluginPanel = defineFixture({
  width: 390,
  render: () => (
    <BotPageBar width={350} activeTab="bot-activity" items={BOT_PAGE_ITEMS_WITH_PLUGIN} />
  )
})

// With an Activity count there is less room, so Files drops its title after the plugin's.
export const defaultWidthWithPluginPanelAndCount = defineFixture({
  width: 390,
  render: () => (
    <BotPageBar
      width={350}
      activeTab="bot-activity"
      items={BOT_PAGE_ITEMS_WITH_PLUGIN.map((item) =>
        item.id === 'bot-activity' ? { ...item, count: 2, countLabel: '2 need you' } : item
      )}
    />
  )
})

// Seven plugin panels at the default width, with the last one opened from More: it keeps its title
// and the closed tabs that no longer fit move under More.
const BOT_PAGE_ITEMS_WITH_SEVEN_PLUGINS = getVisibleRightSidebarActivityItems(
  [
    ...BOT_PAGE_ITEMS,
    ...getPluginPanelActivityItems(
      Array.from({ length: 7 }, (_, index) => ({
        id: `panel${index}`,
        title: `Notes ${index}`,
        icon: 'book',
        tabKey: `plugin:samples.notes/panel${index}` as const,
        pluginKey: 'samples.notes',
        pluginName: 'Notes'
      }))
    ).map((item) => ({ ...item, labeledTab: true }))
  ],
  { isFolder: true, isFolderWorkspace: true, hasRemoteHost: false, isBot: true }
)

export const pluginPanelOpenFromMore = defineFixture({
  width: 390,
  render: () => (
    <BotPageBar
      width={350}
      activeTab="plugin:samples.notes/panel6"
      items={BOT_PAGE_ITEMS_WITH_SEVEN_PLUGINS}
    />
  )
})

// One-character plugin titles opened from More at the 237px and narrowest 220px sidebars: closed tabs
// move under More so the open title stays readable beside More.
const botPageItemsWithSevenPlugins = (lastTitle: string) =>
  BOT_PAGE_ITEMS_WITH_SEVEN_PLUGINS.map((item) =>
    item.id === 'plugin:samples.notes/panel6' ? { ...item, title: lastTitle } : item
  )

async function openMore(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[data-slot="dropdown-menu-trigger"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  for (let tries = 0; tries < 60 && !document.querySelector('[role="menuitem"]'); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function openLastFromMore(frame: HTMLElement): Promise<void> {
  await openMore(frame)
  ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1)?.click()
}

export const oneCharacterTitleOpenFromMore = defineFixture({
  width: 277,
  render: () => (
    <BotPageBar width={237} activeTab="bot-activity" items={botPageItemsWithSevenPlugins('W')} />
  ),
  interact: openLastFromMore
})

export const oneCharacterTitleOpenFromMoreNarrowest = defineFixture({
  width: 260,
  render: () => (
    <BotPageBar width={220} activeTab="bot-activity" items={botPageItemsWithSevenPlugins('中')} />
  ),
  interact: openLastFromMore
})

// A repo's tabs in a bar too narrow for all of them: Checks moves under More, with its status.
const REPO_OVERFLOW_ITEMS: ActivityBarItem[] = [
  { id: 'explorer', icon: Files, title: 'Explorer', shortcut: '' },
  { id: 'source-control', icon: GitBranch, title: 'Source Control', shortcut: '' },
  { id: 'workspaces', icon: SquareStack, title: 'Workspaces', shortcut: '' },
  { id: 'vault', icon: Lock, title: 'Vault', shortcut: '' },
  { id: 'plugin:test:panel', pluginKey: 'test', title: 'Plugin', icon: Plug, shortcut: '' },
  { id: 'checks', icon: ListChecks, title: 'Checks', shortcut: '' }
]

export const checksOverflowPassingMenuOpen = defineFixture({
  width: 260,
  render: () => (
    <BotPageBar
      width={220}
      activeTab="explorer"
      items={REPO_OVERFLOW_ITEMS}
      checksStatus="success"
    />
  ),
  interact: openMore
})

export const checksOverflowFailingMenuOpen = defineFixture({
  width: 260,
  render: () => (
    <BotPageBar
      width={220}
      activeTab="explorer"
      items={REPO_OVERFLOW_ITEMS}
      checksStatus="failure"
    />
  ),
  interact: openMore
})

// A repo's icon tabs with failing checks: the status dot rings the selected pill, then the strip.
export const repoTabsChecksFailingSelected = defineFixture({
  width: 440,
  render: () => (
    <BotPageBar width={400} activeTab="checks" items={REPO_OVERFLOW_ITEMS} checksStatus="failure" />
  )
})

export const repoTabsChecksFailing = defineFixture({
  width: 440,
  render: () => (
    <BotPageBar
      width={400}
      activeTab="explorer"
      items={REPO_OVERFLOW_ITEMS}
      checksStatus="failure"
    />
  )
})
