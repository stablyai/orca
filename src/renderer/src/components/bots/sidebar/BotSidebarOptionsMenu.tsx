import React from 'react'
import { FunnelX, GitBranch, Moon, Pause, SquareArrowOutUpRight, Users } from 'lucide-react'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { RowDisplayItems } from '@/components/sidebar/threads/ThreadDisplayMenu'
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
import { pickerExecutionHosts } from '#shared/execution-host/managed-orcad-execution-host'
import {
  botSidebarHostOptions,
  shouldShowBotHostFilter,
  type HostedEntry
} from '#shared/bots/sidebar/bot-sidebar-host-filter'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isSharedBotHost,
  useSharedBotHosts,
  useTeamSharingOffered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  BOT_GROUP_WORKERS_UNDER_IDS,
  BOT_SIDEBAR_SORT_CHOICES,
  countActiveBotSidebarFilters,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotGroupWorkersUnder,
  type BotSidebarSortBy
} from '#shared/bots/sidebar/bot-sidebar-view'
import { BOT_SORT_LABELS } from './ordering/bot-manual-sort-switch'
import { appStoreActions } from '@/store/actions'

const SORT_DESCRIPTIONS: Partial<Record<BotSidebarSortBy, (t: Translate) => string>> = {
  manual: (t) =>
    t('bots.options.sortManualDescription', 'Drag bots to arrange them. New bots go on top.'),
  smart: (t) =>
    t('bots.options.sortSmartDescription', 'Bots that need you, then most recent activity.')
}

const GROUP_WORKERS_CHOICES: Record<
  BotGroupWorkersUnder,
  { label: (t: Translate) => string; description: (t: Translate) => string }
> = {
  group: {
    label: (t) => t('bots.options.groupWorkersUnderGroup', 'Under group'),
    description: (t) =>
      t(
        'bots.options.groupWorkersUnderGroupDescription',
        'List workers started in a group chat under that group.'
      )
  },
  bot: {
    label: (t) => t('bots.options.groupWorkersUnderBot', 'Under bot'),
    description: (t) =>
      t(
        'bots.options.groupWorkersUnderBotDescription',
        'List all of a bot’s workers under the bot.'
      )
  }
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
  onMenuOpenChange
}: {
  entries: readonly HostedEntry[]
  onMenuOpenChange?: (open: boolean) => void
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
  const showGroupWorkers =
    entries.some((entry) => entry.kind === 'group') ||
    view.groupWorkersUnder !== DEFAULT_BOT_SIDEBAR_VIEW.groupWorkersUnder
  const title = t('bots.options.title', 'Bot options')
  const choices = BOT_SIDEBAR_SORT_CHOICES.map(({ id }) => ({
    id,
    label: BOT_SORT_LABELS[id](t),
    description: SORT_DESCRIPTIONS[id]?.(t) ?? null
  }))
  const groupWorkerChoices = BOT_GROUP_WORKERS_UNDER_IDS.map((id) => ({
    id,
    label: GROUP_WORKERS_CHOICES[id].label(t),
    description: GROUP_WORKERS_CHOICES[id].description(t)
  }))
  return (
    <SidebarOptionsPopover
      ariaLabel={
        activeFilterCount > 0
          ? t('bots.options.activeFilters', 'Bot options ({{count}} filters active)', {
              count: activeFilterCount,
              defaultValue_one: 'Bot options ({{count}} filter active)'
            })
          : title
      }
      tooltip={title}
      onMenuOpenChange={onMenuOpenChange}
    >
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
      {showGroupWorkers ? (
        <OptionChoiceSubmenu
          label={t('bots.options.groupWorkers', 'Group workers')}
          choices={groupWorkerChoices}
          value={view.groupWorkersUnder}
          onChange={(groupWorkersUnder) => setView({ groupWorkersUnder })}
        />
      ) : null}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          {t('bots.options.workerDisplay', 'Worker display')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <RowDisplayItems
            display={view.workerDisplay}
            onChange={(patch) => setView({ workerDisplay: { ...view.workerDisplay, ...patch } })}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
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
      {activeFilterCount > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setView({
                hidePausedBots: false,
                hideSleepingBots: false,
                hideSleepingWorkers: false,
                ...(showHidePoppedOut ? { hidePoppedOutBots: false } : {}),
                ...(showHideShared ? { hideSharedBots: false } : {})
              })
              if (hostFiltered) {
                appStoreActions.setBotsVisibleHostIds(null)
              }
            }}
          >
            <FunnelX className="size-3.5" />
            {t('bots.items.filter.clearAll', 'Clear filters')}
          </DropdownMenuItem>
        </>
      ) : null}
    </SidebarOptionsPopover>
  )
}
