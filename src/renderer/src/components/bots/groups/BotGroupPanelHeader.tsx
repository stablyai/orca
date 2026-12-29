// The top of a group's Items tab, in a bot header's shape: the group's own picture (its sidebar row's
// faces) opening its member list, its name, a counts-only line, then the filter, gear and more.
import { Suspense, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  ChevronDown,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Settings,
  Trash2,
  Users
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  startBotGroupMain,
  selectActiveBotGroupRoomId
} from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAllBotOthersWorkPaneKeys } from '@/lib/bot-own-work'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import {
  BOT_GROUP_FACE_SLOT,
  botGroupFaces
} from '../../../../../shared/bots/groups/bot-group-face-layout'
import {
  botGroupUncountedTurns,
  type BotGroupCountedSessions
} from '../../../../../shared/bots/groups/bot-group-status'
import { botErrorMessage } from '../core/bot-presentation'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotGroupFaces } from './BotGroupFaces'
import { botQuietLine } from '../panel/BotPanelHeader'

const LazyBotGroupMembersDialog = lazy(() =>
  import('./BotGroupMembersDialog').then((module) => ({ default: module.BotGroupMembersDialog }))
)
import { BotPanelHostLine } from '../panel/BotPanelHostLine'
import { BotRowLineText, useBotRowLine } from '../sidebar/rows/BotRowActivityLine'
import { BotItemsFilterChip } from '../items/list/BotItemsFilter'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useBotGroupDelete } from './use-bot-group-delete'

/** The header's picture slot, a bot header's `size-9`. */
const PICTURE = 36
/** Members the menu lists before it scrolls. */
const MENU_ROWS = 6
/** Names the picture's label lists before "and N more". */
const NAMED = 3

function MemberRow({ bot }: { bot: Bot }): React.JSX.Element {
  const home = useAppStore((state) =>
    selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId)
  )
  return (
    <DropdownMenuItem onSelect={() => void openBotHomeTab(bot)}>
      <BotAvatar bot={bot} className="size-7 shrink-0 rounded-full text-sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-5">{bot.name}</span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">
          {home ? <MemberLine bot={bot} home={home} /> : null}
        </span>
      </span>
    </DropdownMenuItem>
  )
}

/** The member's sidebar line, which says when it waits on you, works or is paused. */
function MemberLine({
  bot,
  home
}: {
  bot: Bot
  home: NonNullable<ReturnType<typeof selectFolderWorkspaceOnHost>>
}): React.JSX.Element | null {
  const { line, limit, now } = useBotRowLine(bot, home)
  return line || limit ? <BotRowLineText line={line} limit={limit} now={now} /> : null
}

/** The group's saved rooms, so a thread with no tab on this computer can still be opened. Mounted
 *  only while the menu is open. */
function GroupChats({ group, offline }: { group: BotGroup; offline: boolean }): React.JSX.Element {
  const active = useAppStore(selectActiveBotGroupRoomId)
  return (
    <DropdownMenuRadioGroup
      value={active ?? ''}
      onValueChange={(roomId) =>
        void openBotGroup(group, roomId).catch((error: unknown) => {
          const unavailable = error instanceof BotGroupRoomUnavailableError ? error : null
          if (!unavailable?.userNotified) {
            toast.error(unavailable?.message ?? botErrorMessage(error))
          }
        })
      }
    >
      <DropdownMenuRadioItem value={group.id} indicator="check" disabled={offline}>
        <Users />
        <span className="truncate">{group.name}</span>
      </DropdownMenuRadioItem>
      {group.threads?.map((thread) => (
        <DropdownMenuRadioItem
          key={thread.id}
          value={thread.id}
          indicator="check"
          disabled={offline}
        >
          <MessageSquare />
          <span className="truncate">{botGroupRoomLabel(group, thread.id)}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

const createUncountedTurnsSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      group: BotGroup,
      othersPaneKeys: ReadonlySet<string>,
      counted: BotGroupCountedSessions
    ) =>
      botGroupUncountedTurns(
        group,
        state.agentStatusByPaneKey,
        getAgentStatusEpochNow(state.agentStatusEpoch),
        othersPaneKeys,
        counted
      )
  )

function useNewMainChat(group: BotGroup) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async () => {
    if (
      !(await confirm({
        title: t('bots.groups.newMainTitle', 'Start a new main chat in {{name}}?', {
          name: group.name
        }),
        description: t(
          'bots.groups.newMainDescription',
          'The current chat will move to the Chats menu. Members start with empty conversations and keep their saved memories. Other threads and reply settings stay the same.'
        ),
        confirmLabel: t('bots.groups.newMainConfirm', 'Start new main chat'),
        confirmVariant: 'default'
      }))
    ) {
      return
    }
    const title = t('bots.groups.previousMain', 'Previous main chat · {{number}}', {
      number: (group.threads?.length ?? 0) + 1
    })
    try {
      if ((await startBotGroupMain(group, title)) === 'open-failed') {
        toast.warning(
          t(
            'bots.groups.newMainOpenFailed',
            'The new main chat was created but could not be shown. Reopen the group to see it.'
          )
        )
      }
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
  }
}

export function BotGroupPanelHeader({
  group,
  members,
  needsYou: membersNeedYou,
  working: membersWorking,
  countedSessions,
  next,
  now,
  onReturnToGroup,
  filter
}: {
  group: BotGroup
  members: readonly Bot[]
  /** Every member's whole Needs you, as each one's own tab counts it. */
  needsYou: number
  working: number
  /** The chat sessions `needsYou` and `working` include, so a live turn counts once. */
  countedSessions: BotGroupCountedSessions
  /** The members' soonest run, said while nothing waits or works. */
  next: { bot: Bot; at: number } | null
  now: number
  /** Set while the tab also lists work from outside the group. */
  onReturnToGroup?: () => void
  filter: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  // The group's own server, so an empty room still says it is down.
  const offline = useBotHostOffline(group.hostId)
  const othersPaneKeys = useAllBotOthersWorkPaneKeys()
  const [selectUncountedTurns] = useState(createUncountedTurnsSelector)
  const uncounted = useAppStoreFields(
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    useShallow((state) => selectUncountedTurns(state, group, othersPaneKeys, countedSessions))
  )
  const needsYou = membersNeedYou + uncounted.needsYou
  const working = membersWorking + uncounted.working
  const [managing, setManaging] = useState(false)
  const deleteGroup = useBotGroupDelete()
  const newMain = useNewMainChat(group)
  const names = members.slice(0, NAMED).map((bot) => bot.name)
  const membersLabel =
    members.length > NAMED
      ? t('bots.groups.panel.membersMore', 'Members: {{names}} and {{count}} more', {
          names: names.join(', '),
          count: members.length - NAMED
        })
      : t('bots.groups.panel.membersNamed', 'Members: {{names}}', { names: names.join(', ') })
  const settingsLabel = t('bots.groups.panel.settings', 'Group settings…')
  const moreLabel = t('bots.panel.more', 'More')
  const needs = t('bots.connectors.needYou', '{{count}} need you', {
    count: needsYou,
    defaultValue_one: '{{count}} needs you'
  })
  const workingText = t('sidebar.agentSummary.stateCount.working', '{{count}} working', {
    count: working,
    defaultValue_one: '{{count}} working'
  })
  const idle = botQuietLine(
    { running: null, next: next ? { name: next.bot.name, at: next.at } : null },
    now
  )
  const line = (compact: boolean): React.ReactNode =>
    needsYou > 0 || working > 0 ? (
      <>
        {needsYou > 0 ? needs : null}
        {needsYou > 0 && working > 0 ? (
          <span className="@max-[284px]:hidden">{` · ${workingText}`}</span>
        ) : working > 0 ? (
          workingText
        ) : null}
      </>
    ) : idle.short === null || compact ? (
      (idle.short ?? idle.text)
    ) : (
      <>
        <span className="@max-[284px]:hidden">{idle.text}</span>
        <span className="hidden @max-[284px]:inline">{idle.short}</span>
      </>
    )
  const groupName = (
    <span className="block truncate text-sm font-semibold leading-5">{group.name}</span>
  )
  const chatsLabel = t('bots.chats.title', 'Chats')
  const fullLine =
    needsYou > 0 && working > 0
      ? `${needs} · ${workingText}`
      : needsYou > 0
        ? needs
        : working > 0
          ? workingText
          : idle.text
  return (
    <div className="flex flex-wrap items-center gap-2.5 px-2 pb-1 pt-1 @max-[284px]:gap-1.5">
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={membersLabel}
                className="relative size-9 shrink-0 rounded-[9px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:ring-1 data-[state=open]:ring-ring"
              >
                {members.length > 0 ? (
                  <BotGroupFaces
                    faces={botGroupFaces(members, (bot) => bot.id, PICTURE / BOT_GROUP_FACE_SLOT)}
                    className="size-9"
                  />
                ) : (
                  <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-input text-muted-foreground">
                    <Users className="size-4" />
                  </span>
                )}
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" sideOffset={4}>
            {t('bots.groups.panel.members', 'Members')}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>
            {t('bots.groups.panel.membersCount', 'Members {{count}}', { count: members.length })}
          </DropdownMenuLabel>
          <div
            className="scrollbar-sleek overflow-y-auto"
            style={{ maxHeight: `${MENU_ROWS * 2.75}rem` }}
          >
            {members.map((bot) => (
              <MemberRow key={bot.id} bot={bot} />
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="min-w-0 flex-1">
        {group.threads?.length ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="inline"
                aria-label={`${group.name} · ${chatsLabel}`}
                className="flex h-5 max-w-full"
              >
                {groupName}
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={6}
              className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-72"
            >
              <DropdownMenuLabel className="flex items-center justify-between">
                {chatsLabel}
                {offline ? (
                  <span className="font-normal">{t('bots.offline', 'Offline')}</span>
                ) : null}
              </DropdownMenuLabel>
              <GroupChats group={group} offline={offline} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          groupName
        )}
        <BotPanelHostLine hostId={group.hostId} offline={offline} title={fullLine}>
          {(compact) =>
            members.length > 0
              ? line(compact)
              : t('bots.groups.panel.noMembers', 'No bots in this group')
          }
        </BotPanelHostLine>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {filter}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={settingsLabel}
              onClick={() => setManaging(true)}
            >
              <Settings className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {settingsLabel}
          </TooltipContent>
        </Tooltip>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost-muted" size="icon-xs" aria-label={moreLabel}>
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {moreLabel}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            {group.hostId === 'local' && !group.remoteMembers?.length ? (
              <DropdownMenuItem
                disabled={offline || !group.members.length}
                onSelect={() => void newMain()}
              >
                <MessageSquarePlus />
                {t('bots.groups.newMainMenu', 'New main chat…')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => setManaging(true)}>
              <Users />
              {t('bots.groups.manageMembersMenu', 'Manage members…')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => void deleteGroup(group)}>
              <Trash2 />
              {t('bots.groups.deleteGroupMenu', 'Delete group…')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {onReturnToGroup ? (
        <div className="flex basis-full">
          <BotItemsFilterChip
            name={t('bots.groups.items.filterEverywhere', 'Everywhere')}
            onRemove={onReturnToGroup}
          />
        </div>
      ) : null}
      {managing ? (
        <Suspense fallback={null}>
          <LazyBotGroupMembersDialog group={group} onClose={() => setManaging(false)} />
        </Suspense>
      ) : null}
    </div>
  )
}
