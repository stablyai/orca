import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isBotHostDown, useBotHostDown } from '@/lib/bot-host-views'
import { readBotHostIds } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useBotWorkspaceActivityStatus } from './use-bot-home-status'
import { HighlightedText } from '@/components/worktree-jump/rows/worktree-jump-palette-row-content'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import { foldBotStatus } from '../../../../shared/bots/bot-row-status'
import { botGroupRowLine } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { MatchRange } from '../../../../shared/palette-match/normalized-text'
import { botPurposeSnippet } from '../../../../shared/bots/bot-sidebar-search'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { BotGroupTabIcon } from './BotGroupTabIcon'
import { BotRowLineText, useBotRowLine } from './BotRowActivityLine'
import { UpNextIcon } from './BotUpNextCount'

/** Which bot servers are unreachable, as one string so a catalog rebuilds only when that changes. */
export function readOfflineHostKey(): string {
  return readBotHostIds().filter(isBotHostDown).join('\n')
}

/** A bot's palette line: offline, then waiting on you, then why it matched, then what it last did. */
export function BotPaletteLine({
  bot,
  home,
  purpose,
  purposeRanges,
  skipHostReads = false
}: {
  bot: Bot
  home: FolderWorkspace
  purpose: string
  /** Where the query matched the purpose; null when it didn't. */
  purposeRanges: readonly MatchRange[] | null
  skipHostReads?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { line, now, needsYou } = useBotRowLine(bot, home, undefined, { skipHostReads })
  // Says so while its server is down, as its sidebar row does.
  const down = useBotHostDown(bot.hostId)
  const offline = down !== null
  const matchedPurpose = purposeRanges !== null && purposeRanges.length > 0 && purpose !== ''
  // Read whenever the purpose matched, even when offline or waiting shows instead.
  const matchNote = matchedPurpose ? (
    <span className="sr-only"> {t('bots.palette.matchesPurpose', 'Matches purpose.')}</span>
  ) : null
  // Offline, then waiting on you, then why it matched, then what it last did.
  const waiting = needsYou || line?.kind === 'wait' || line?.kind === 'needYouElsewhere'
  if (matchedPurpose && !offline && !waiting) {
    const snippet = botPurposeSnippet(purpose, purposeRanges)
    return (
      <>
        <HighlightedText text={snippet.text} matchRanges={snippet.ranges} />
        {matchNote}
      </>
    )
  }
  if (!line && !offline) {
    return purpose ? (
      <>
        {purpose}
        {matchNote}
      </>
    ) : null
  }
  return (
    <span className={cn(home.isUnread && !offline && 'text-foreground')}>
      <BotRowLineText line={line} now={now} down={down} />
      {matchNote}
    </span>
  )
}

/** The sidebar's picture with its status on the corner; idle shows no mark. */
export function BotPaletteAvatar({
  bot,
  home
}: {
  bot: Bot
  home: FolderWorkspace
}): React.JSX.Element {
  const status = foldBotStatus(
    useBotWorkspaceActivityStatus(folderWorkspaceKey(home.id)),
    bot.paused
  )
  return (
    <AvatarWithStatus status={status === 'working' || status === 'permission' ? status : null}>
      <BotAvatar bot={bot} className="size-4 rounded text-[9px]" />
    </AvatarWithStatus>
  )
}

export function BotGroupPaletteAvatar({
  group,
  members
}: {
  group: BotGroup
  members: readonly Bot[]
}): React.JSX.Element {
  const status = useAppStoreFields(['agentStatusByPaneKey', 'agentStatusEpoch'], (state) =>
    botGroupStatus(
      group,
      state.agentStatusByPaneKey,
      getAgentStatusEpochNow(state.agentStatusEpoch)
    )
  )
  return (
    <AvatarWithStatus status={status === 'working' || status === 'permission' ? status : null}>
      <BotGroupTabIcon members={members} />
    </AvatarWithStatus>
  )
}

function AvatarWithStatus({
  status,
  children
}: {
  status: 'working' | 'permission' | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="relative flex">
      {children}
      {status ? (
        <span className="absolute -right-1 -bottom-1 flex rounded-full bg-popover p-px">
          <StatusIndicator status={status} showTooltip={false} />
        </span>
      ) : null}
    </span>
  )
}

/** The sidebar row's line, inline; a bot with no activity yet shows what it is for. */
export function BotGroupPaletteLine({
  group,
  home,
  members
}: {
  group: BotGroup
  home: FolderWorkspace
  members: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const line = botGroupRowLine(group, members, t('bots.groups.you', 'You'))
  return (
    <span className={cn(home.isUnread && 'text-foreground')}>
      <BotRowLineText line={{ kind: 'activity', place: null, ...line }} now={now} />
    </span>
  )
}

export function BotPaletteUpNext({ bot }: { bot: BotRef }): React.JSX.Element | null {
  const t = useTranslate()
  const count = useBotUpNextUnseen(bot)
  if (count === 0) {
    return null
  }
  return (
    <span
      className="flex items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
      aria-label={t('bots.palette.upNext', '{{count}} new suggestions', {
        count,
        defaultValue_one: '{{count}} new suggestion'
      })}
    >
      <UpNextIcon className="size-3" aria-hidden="true" />
      {count}
    </span>
  )
}
