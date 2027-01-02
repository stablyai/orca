// Minimal's one-line Bots rows: what a bot's or folder's second line and picture corner say in Classic sits at the row's end.
import { useSyncExternalStore } from 'react'
import { Loader2, Pause, Unplug } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { StateIndicatorTooltip } from '@/components/agent/status/StateIndicatorTooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { readBotHostDown, useBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import { isOthersBot } from '@/lib/bots/others-bot'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  countLiveBotWorkspaces,
  type BotWorkspaceLiveCounts
} from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotAvatarStatusBadge } from '../../avatars/bot-avatar-status-badge'
import type { UsageLimitStopBadgeTip } from '../../core/BotUsageLimitMark'
import type { BotAskPanes } from '../../folders/bot-folder-attention'
import type { BotSidebarSelectionEntry } from '../ordering/use-bot-sidebar-selection'
import {
  minimalBotMark,
  useBotEntryWorkerStatuses,
  useBotGroupRowMarks,
  useBotRowMarks,
  type BotRowMarkInput,
  type MinimalBotMark
} from './bot-row-marks'
import { botHostDownText, useBotRowLine } from './BotRowActivityLine'
import { useBotSidebarEntryWorkspaces } from './use-bot-sidebar-entry-workspaces'

export const MINIMAL_BOT_ROW_HEIGHT = 28

export const minimalAvatarClassName = 'size-4.5 rounded text-3xs'

/** A folder's rows sit under its icon, on a line from its chevron. */
export const MINIMAL_FOLDER_CHILD_CLASS_NAME =
  'relative pl-4.5 before:pointer-events-none before:absolute before:inset-y-0 before:left-[17px] before:w-px before:bg-worktree-sidebar-divider'

export function useMinimalBotRows(): boolean {
  return useAppStoreKey('botSidebarView', (view) => view.rowStyle === 'minimal')
}

function UnreadDot(): React.JSX.Element {
  // The name says it to screen readers.
  return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground" />
}

/** The end of a Minimal row. Its badge holds the status too, so the fold control needs no other description. */
export function minimalBotRowEnd({
  marks,
  windowMark,
  isUnread,
  needsYou,
  age
}: {
  marks: BotRowMarkInput
  windowMark: React.ReactNode
  isUnread: boolean
  needsYou: React.ReactNode
  age: React.ReactNode
}): {
  value: React.ReactNode
  badge: React.ReactNode
  unread: boolean
  describedBy?: undefined
} {
  const mark = minimalBotMark(marks)
  const unread = isUnread && mark !== 'down'
  const { moving } = marks
  return {
    value: mark === 'working' || windowMark ? null : age,
    unread,
    badge:
      mark || moving || unread || needsYou || windowMark ? (
        <span className="flex items-center gap-1.5">
          {moving ? (
            <LabeledIcon label={moving.text}>
              {moving.stopped ? <AgentQuestionIcon className="size-3" /> : downIcon('connecting')}
            </LabeledIcon>
          ) : null}
          <MinimalMark mark={mark} counted={Boolean(needsYou)} {...marks} />
          {unread ? <UnreadDot /> : null}
          {needsYou}
          {windowMark}
        </span>
      ) : null
  }
}

function MinimalMark({
  mark,
  counted,
  down = null,
  ended = false,
  belongsTo = null,
  retrying = null,
  stopTip = null
}: {
  mark: MinimalBotMark
  /** A needs-you count beside it already says it needs you. */
  counted: boolean
  down?: BotHostDown
  ended?: boolean
  belongsTo?: string | null
  retrying?: string | null
  stopTip?: UsageLimitStopBadgeTip | null
}): React.JSX.Element | null {
  const t = useTranslate()
  switch (mark) {
    case 'down':
      return ended ? (
        <LabeledIcon label={t('bots.row.noLongerShared', 'No longer shared')}>
          {downIcon('offline')}
        </LabeledIcon>
      ) : (
        down && <LabeledIcon label={botHostDownText(t, down)}>{downIcon(down)}</LabeledIcon>
      )
    case 'failed':
    case 'unconfirmed':
      return (
        <LabeledIcon label={unresolvedText(t, mark)}>
          <AgentQuestionIcon className="size-3" />
        </LabeledIcon>
      )
    case 'paused':
      return (
        <LabeledIcon label={belongsTo ?? t('bots.row.paused', 'Paused')}>
          <Pause className="size-3 text-muted-foreground" />
        </LabeledIcon>
      )
    case 'permission':
      return counted ? null : <BotAvatarStatusBadge inline status={mark} sleeping={false} />
    case 'working':
      return retrying ? (
        <LabeledIcon label={retrying}>
          <AgentWorkingSpinner size={10} />
        </LabeledIcon>
      ) : (
        <BotAvatarStatusBadge inline status={mark} sleeping={false} />
      )
    case 'limit':
      return <BotAvatarStatusBadge inline status={null} sleeping={false} stopTip={stopTip} />
    case null:
      return null
  }
}

function unresolvedText(t: Translate, mark: 'failed' | 'unconfirmed'): string {
  return mark === 'failed'
    ? t('workspace.activity.failed', 'Failed')
    : t('workspace.activity.unconfirmed', 'Couldn’t confirm')
}

function downIcon(down: BotHostDown): React.JSX.Element {
  return down === 'connecting' ? (
    <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
  ) : (
    <Unplug className="size-3" />
  )
}

function LabeledIcon({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <StateIndicatorTooltip label={label}>
      <span role="img" aria-label={label} className="flex shrink-0">
        {children}
      </span>
    </StateIndicatorTooltip>
  )
}

/** Whether a row of the folder is unread; an unreachable one's mark is only its last known state. */
export function useMinimalFolderUnread(members: readonly BotSidebarSelectionEntry[]): boolean {
  const read = (): boolean =>
    members.some(
      (entry) =>
        entry.home.isUnread &&
        !(entry.kind === 'bot' && isOthersBot(entry.bot)) &&
        !readBotHostDown(entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId)
    )
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}

type FolderMarks = {
  working: number
  stopTip: UsageLimitStopBadgeTip | null
  asks: 'permission' | 'failed' | 'unconfirmed' | null
}

type FolderEndProps = {
  members: readonly BotSidebarSelectionEntry[]
  permissions: BotAskPanes
  /** Each bot's workers in workspaces that aren't its own, by entry id. */
  elsewhere?: ReadonlyMap<string, BotWorkspaceLiveCounts>
  unread: boolean
  needsYou: React.ReactNode
  /** What the rows before `index` mark. */
  marks?: FolderMarks
  index?: number
}

const NO_MARKS: FolderMarks = { working: 0, stopTip: null, asks: null }

/** What a folded folder's rows would mark. Each member reads its own row's hooks and hands the sum on. */
export function MinimalFolderEnd(props: FolderEndProps): React.JSX.Element | null {
  const { members, unread, needsYou, marks = NO_MARKS, index = 0 } = props
  const t = useTranslate()
  const entry = members[index]
  if (entry) {
    return entry.kind === 'bot' ? (
      <FoldedBot key={entry.id} {...props} entry={entry} />
    ) : (
      <FoldedGroup key={entry.id} {...props} entry={entry} />
    )
  }
  const { working, stopTip, asks } = marks
  const label = t('bots.panel.working', '{{count}} working', { count: working })
  return working || stopTip || asks || unread || needsYou ? (
    <span className="flex items-center gap-1.5">
      <MinimalMark mark={stopTip && 'limit'} counted={false} stopTip={stopTip} />
      <MinimalMark mark={asks} counted={Boolean(needsYou)} />
      {working > 0 ? (
        <span
          role="img"
          aria-label={label}
          className="flex items-center gap-1 text-3xs font-semibold text-agent-working-text tabular-nums"
        >
          <AgentWorkingSpinner size={10} />
          {working}
        </span>
      ) : null}
      {unread ? <UnreadDot /> : null}
      {needsYou}
    </span>
  ) : null
}

function withRow(
  { marks = NO_MARKS, index = 0, ...props }: FolderEndProps,
  row: BotRowMarkInput
): FolderEndProps {
  const mark = minimalBotMark(row)
  return {
    ...props,
    index: index + 1,
    marks: {
      working: marks.working + Number(mark === 'working'),
      stopTip: marks.stopTip ?? (mark === 'limit' ? (row.stopTip ?? null) : null),
      asks:
        marks.asks === 'failed' || mark === 'failed' || row.moving?.stopped
          ? 'failed'
          : mark === 'unconfirmed'
            ? mark
            : (marks.asks ?? (mark === 'permission' ? mark : null))
    }
  }
}

function FoldedBot({
  entry: { id, bot, home },
  ...props
}: FolderEndProps & {
  entry: Extract<BotSidebarSelectionEntry, { kind: 'bot' }>
}): React.JSX.Element {
  const isMarker =
    getSidebarWorkspaceMarkerWindowKey(
      folderWorkspaceKey(home.id),
      bot.hostId,
      useWindowOwnershipIndex()
    ) !== null
  const { workspaces } = useBotSidebarEntryWorkspaces(bot, home)
  const workers = useBotEntryWorkerStatuses(bot, workspaces, isMarker)
  const elsewhere = props.elsewhere?.get(id)
  const activity = useBotRowLine(bot, home, undefined, {
    skipHostReads: isMarker,
    skipIdleTicks: true,
    asks: props.permissions.get(botRefKey(bot))?.length ?? 0,
    elsewhere
  })
  const row = useBotRowMarks(
    bot,
    activity,
    useBotHostDown(bot.hostId),
    isMarker,
    countLiveBotWorkspaces(workers.values(), elsewhere)
  )
  return <MinimalFolderEnd {...withRow(props, row)} />
}

function FoldedGroup({
  entry: { group, home },
  ...props
}: FolderEndProps & {
  entry: Extract<BotSidebarSelectionEntry, { kind: 'group' }>
}): React.JSX.Element {
  return <MinimalFolderEnd {...withRow(props, useBotGroupRowMarks(group, home))} />
}
