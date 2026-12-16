import React from 'react'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  GitBranch,
  Moon,
  Pause,
  SquareArrowOutUpRight,
  Users
} from 'lucide-react'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS } from '@/components/sidebar/sidebar-header-reveal'
import { cn } from '@/lib/class-names'
import { FilterToggleRow } from '@/components/sidebar/worktree-list/controls/FilterToggleRow'
import { OptionChoiceSubmenu } from '@/components/sidebar/worktree-list/controls/OptionChoiceSubmenu'
import { SidebarOptionsPopover } from '@/components/sidebar/worktree-list/controls/SidebarOptionsPopover'
import { SidebarHostScopeMenuSection } from '@/components/sidebar/worktree-list/controls/SidebarHostScopeMenuSection'
import { SectionHeading } from '@/components/sidebar/worktree-list/controls/workspace-options-menu-items'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import {
  getSidebarHostVisibilityLabel,
  type SidebarHostOption
} from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { pickerExecutionHosts } from '../../../../shared/execution-host/managed-orcad-execution-host'
import {
  botSidebarHostOptions,
  shouldShowBotHostFilter,
  type HostedEntry
} from '../../../../shared/bots/bot-sidebar-host-filter'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isSharedBotHost,
  useSharedBotHosts,
  useTeamSharingOffered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  BOT_SIDEBAR_SORT_CHOICES,
  countActiveBotSidebarFilters,
  type BotSidebarSortBy
} from '../../../../shared/bots/bot-sidebar-view'
import { appStoreActions } from '@/store/actions'
import type { BotCollapseAll } from './use-bot-collapse-all'

// Take the render's t: React Compiler caches the choices on their inputs, so module translate()
// here kept the sort menu in the previous language after a switch.
const SORT_LABELS: Record<BotSidebarSortBy, (t: Translate) => string> = {
  manual: (t) => t('bots.options.sortManual', 'Manual'),
  smart: (t) => t('bots.options.sortSmart', 'Agent Activity'),
  recent: (t) => t('bots.options.sortRecent', 'Recent'),
  name: (t) => t('bots.options.sortName', 'Name')
}
const SORT_DESCRIPTIONS: Partial<Record<BotSidebarSortBy, (t: Translate) => string>> = {
  manual: (t) =>
    t('bots.options.sortManualDescription', 'Drag bots to arrange them. New bots go on top.'),
  smart: (t) =>
    t('bots.options.sortSmartDescription', 'Bots that need you, then most recent activity.')
}

function BotHostsOptionItem({
  botHostOptions
}: {
  botHostOptions: readonly SidebarHostOption[]
}): React.JSX.Element {
  const t = useTranslate()
  const visibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const setVisibleHostIds = appStoreActions.setBotsVisibleHostIds
  return (
    <SidebarHostScopeMenuSection
      hostVisibilityLabel={getSidebarHostVisibilityLabel(visibleHostIds, botHostOptions, t)}
      hostOptions={botHostOptions}
      preserveWorkspaceBoardOpen={false}
      // Why: the section only calls this to reset to "all hosts".
      setWorkspaceHostScope={() => setVisibleHostIds(null)}
      visibleWorkspaceHostIds={visibleHostIds}
      setVisibleWorkspaceHostIds={setVisibleHostIds}
    />
  )
}

/** The Bots header's options: which computers' bots list, how they order and what they leave out. */
export function BotSidebarOptionsMenu({
  entries,
  collapseAll
}: {
  entries: readonly HostedEntry[]
  collapseAll?: BotCollapseAll | null
}): React.JSX.Element {
  const t = useTranslate()
  const sharingOffered = useTeamSharingOffered()
  const anyShared = useSharedBotHosts().length > 0
  // Hosts lists only this account's own computers that run a bot, never a shared agent's host.
  const { hostOptions } = useSidebarHostScopeOptions()
  const botHostOptions = botSidebarHostOptions(
    hostOptions,
    entries,
    (hostId) => anyShared && isSharedBotHost(hostId)
  )
  const showHosts = useAppStoreKey('botsVisibleHostIds', (botsVisibleHostIds) =>
    shouldShowBotHostFilter(pickerExecutionHosts(botHostOptions).length, botsVisibleHostIds)
  )
  const view = useAppStoreKey('botSidebarView')
  const setView = appStoreActions.setBotSidebarView
  const hostFiltered = useAppStoreKey(
    'botsVisibleHostIds',
    (botsVisibleHostIds) => botsVisibleHostIds !== null
  )
  const showHidePoppedOut = canHidePoppedOut()
  const activeFilterCount =
    countActiveBotSidebarFilters({
      ...view,
      hideSharedBots: sharingOffered && view.hideSharedBots,
      hidePoppedOutBots: showHidePoppedOut && view.hidePoppedOutBots
    }) + Number(hostFiltered)
  // Only while team sharing is offered and something is shared with this account (or on to undo).
  const showHideShared = sharingOffered && (anyShared || view.hideSharedBots)
  const title =
    activeFilterCount > 0
      ? t('bots.options.activeFilters', 'Bot options ({{count}} filters active)', {
          count: activeFilterCount,
          defaultValue_one: 'Bot options ({{count}} filter active)'
        })
      : t('bots.options.title', 'Bot options')
  const choices = BOT_SIDEBAR_SORT_CHOICES.map(({ id }) => ({
    id,
    label: SORT_LABELS[id](t),
    description: SORT_DESCRIPTIONS[id]?.(t) ?? null
  }))
  const popover = (
    <SidebarOptionsPopover ariaLabel={title} tooltip={title}>
      {showHosts ? (
        <>
          <SectionHeading section="show" />
          <BotHostsOptionItem botHostOptions={botHostOptions} />
          <DropdownMenuSeparator />
        </>
      ) : null}
      <OptionChoiceSubmenu
        label={t('bots.options.sortBy', 'Sort by')}
        choices={choices}
        value={view.sortBy}
        onChange={(sortBy) => setView({ sortBy })}
      />
      {collapseAll ? (
        <DropdownMenuItem onSelect={collapseAll.toggle}>
          {collapseAll.allCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
          {collapseAll.allCollapsed
            ? t('bots.section.expandAll', 'Expand all bots')
            : t('bots.section.collapseAll', 'Collapse all bots')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <SectionHeading section="filters" />
      <FilterToggleRow
        icon={<Moon className="size-3.5" />}
        label={t('bots.options.hideSleepingBots', 'Hide sleeping bots')}
        ariaLabel={t(
          'bots.options.hideSleepingBotsAria',
          'Hide bots with nothing running, waiting on you, or unread'
        )}
        checked={view.hideSleepingBots}
        onChange={(hideSleepingBots) => setView({ hideSleepingBots })}
      />
      <FilterToggleRow
        icon={<Pause className="size-3.5" />}
        label={t('bots.options.hidePaused', 'Hide paused bots')}
        checked={view.hidePausedBots}
        onChange={(hidePausedBots) => setView({ hidePausedBots })}
      />
      <FilterToggleRow
        icon={<GitBranch className="size-3.5" />}
        label={t('bots.options.hideSleepingWorkers', 'Hide sleeping workers')}
        ariaLabel={t(
          'bots.options.hideSleepingWorkersAria',
          "Hide a bot's worker workspaces that have nothing running"
        )}
        checked={view.hideSleepingWorkers}
        onChange={(hideSleepingWorkers) => setView({ hideSleepingWorkers })}
      />
      {showHidePoppedOut ? (
        <FilterToggleRow
          icon={<SquareArrowOutUpRight className="size-3.5" />}
          label={t('bots.options.hidePoppedOut', 'Hide popped-out bots')}
          checked={view.hidePoppedOutBots}
          onChange={(hidePoppedOutBots) => setView({ hidePoppedOutBots })}
        />
      ) : null}
      {showHideShared ? (
        <FilterToggleRow
          icon={<Users className="size-3.5" />}
          label={t('bots.options.hideShared', 'Hide shared agents')}
          checked={view.hideSharedBots}
          onChange={(hideSharedBots) => setView({ hideSharedBots })}
        />
      ) : null}
    </SidebarOptionsPopover>
  )
  return (
    <div
      className={cn(
        'flex shrink-0 items-center rounded-md',
        activeFilterCount > 0
          ? 'bg-worktree-sidebar-accent'
          : [
              SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS,
              'can-hover:has-[[aria-expanded=true]]:opacity-100'
            ]
      )}
    >
      {popover}
    </div>
  )
}
