import React, { memo, useMemo, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotWorkspaceActivityStatus } from '../../home-chat/use-bot-home-status'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from './BotSidebarRow'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import {
  WINDOW_MARKER_ROW_SURFACE_CLASS_NAME,
  WindowMarkerBadge
} from '@/components/window-ownership/WindowMarkerBadge'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupFaces } from '#shared/bots/groups/bot-group-face-layout'
import { foldBotStatus } from '#shared/bots/sidebar/bot-row-status'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import {
  botPurposeSnippet,
  splitBotSearchText,
  type BotSearchMatch,
  type BotSearchRange
} from '#shared/bots/sidebar/bot-sidebar-search'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from '../../avatars/bot-avatar-status-badge'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotGroupFaces } from '../../groups/BotGroupFaces'
import { BotGroupContextMenuBody, BotRowContextMenuBody } from './BotRowContextMenu'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { BotTeamShareDialogHost } from '../../team-share/BotTeamShareDialogHost'
import { BotHostOriginBadge, type BotHostOriginBadgeInfo } from '../hosts/BotHostOriginBadge'

export type BotSearchEntry =
  | { kind: 'bot'; id: string; bot: Bot; home: FolderWorkspace }
  | { kind: 'group'; id: string; group: BotGroup; home: FolderWorkspace }

export type BotSearchResultMenuActions = {
  onRename: (entryId: string) => void
  onShareBot?: (botKey: string) => void
  onManageGroupMembers: (group: BotGroup) => void
}

/** Owns search result menu callbacks and the Share dialog so it survives search dismissal. */
export function useBotSearchMenuActions({
  bots,
  onRenameEntry,
  onManageGroupMembers
}: {
  bots: readonly Bot[]
  onRenameEntry: (entryId: string) => void
  onManageGroupMembers: (group: BotGroup) => void
}): { menuActions: BotSearchResultMenuActions; shareDialog: React.JSX.Element | null } {
  const [sharingBotKey, setSharingBotKey] = useState<string | null>(null)
  const sharingOffered = useTeamSharingOffered()
  const sharingBot =
    sharingOffered && sharingBotKey !== null
      ? (bots.find((bot) => botSidebarEntryKey(bot) === sharingBotKey) ?? null)
      : null
  if (sharingBotKey !== null && sharingBot === null) {
    setSharingBotKey(null)
  }
  const menuActions = useMemo<BotSearchResultMenuActions>(
    () => ({
      onRename: onRenameEntry,
      onShareBot: sharingOffered ? setSharingBotKey : undefined,
      onManageGroupMembers
    }),
    [onRenameEntry, sharingOffered, onManageGroupMembers]
  )
  const shareDialog = sharingBot ? (
    <BotTeamShareDialogHost bot={sharingBot} onClose={() => setSharingBotKey(null)} />
  ) : null
  return { menuActions, shareDialog }
}

// Find's match color; contrast on both themes: dark text on a light tint, light text on a dim one.
export const MARK_CLASS = 'rounded-[2px] bg-search-match/45 text-foreground dark:bg-search-match/25'

export function BotSearchMarkedText({
  text,
  ranges
}: {
  text: string
  ranges: readonly BotSearchRange[]
}): React.JSX.Element {
  return (
    <>
      {splitBotSearchText(text, ranges).map((part, index) =>
        part.marked ? (
          <mark key={index} className={MARK_CLASS}>
            {part.text}
          </mark>
        ) : (
          <React.Fragment key={index}>{part.text}</React.Fragment>
        )
      )}
    </>
  )
}

/** A search result: the bot's or group's picture and name, and the purpose words that matched. */
export const BotSearchResultRow = memo(function BotSearchResultRow({
  match,
  enterTarget,
  purposeLine,
  bots,
  onSelect,
  menuActions,
  hostBadge = null
}: {
  match: BotSearchMatch<BotSearchEntry>
  enterTarget: boolean
  purposeLine: string | null
  bots: readonly Bot[]
  onSelect: (entry: BotSearchEntry) => void
  menuActions: BotSearchResultMenuActions
  hostBadge?: BotHostOriginBadgeInfo | null
}): React.JSX.Element {
  const t = useTranslate()
  const ownershipIndex = useWindowOwnershipIndex()
  const { entry, nameRanges, purpose } = match
  const markerWindowKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorkspaceKey(entry.home.id),
    entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId,
    ownershipIndex
  )
  const name = entry.kind === 'bot' ? entry.bot.name : entry.group.name
  const paused = entry.kind === 'bot' && entry.bot.paused
  const snippet = purpose ? botPurposeSnippet(purpose.text, purpose.ranges) : null
  const detail = snippet ? (
    <BotSearchMarkedText text={snippet.text} ranges={snippet.ranges} />
  ) : (
    purposeLine
  )
  const trigger = (
    <button
      type="button"
      data-bot-search-result={entry.id}
      aria-keyshortcuts={enterTarget ? 'Enter' : undefined}
      data-bot-window-marker={markerWindowKey ?? undefined}
      className={cn(
        BOT_SIDEBAR_ROW_CLASS_NAME,
        // shrink-0: the results scroll rather than squash rows when the split caps their height.
        markerWindowKey ? WINDOW_MARKER_ROW_SURFACE_CLASS_NAME : 'worktree-sidebar-card-hover',
        'w-[calc(100%-0.25rem)] shrink-0 scroll-my-0.5 text-left',
        enterTarget && 'group-has-[input:focus]/bot-search:bg-worktree-sidebar-accent',
        // Inset: the card reaches the scroller's edges, which would clip an outer ring.
        'focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset'
      )}
      onClick={() => onSelect(entry)}
      onFocus={(event) =>
        event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      }
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          return
        }
        const direction =
          event.key === 'ArrowDown'
            ? 'nextElementSibling'
            : event.key === 'ArrowUp'
              ? 'previousElementSibling'
              : null
        if (!direction) {
          return
        }
        event.preventDefault()
        const next = event.currentTarget[direction]
        if (next instanceof HTMLButtonElement && next.hasAttribute('data-bot-search-result')) {
          next.focus()
        } else if (event.key === 'ArrowUp') {
          event.currentTarget
            .closest('[data-bot-sidebar-search]')
            ?.querySelector<HTMLInputElement>('input[type=search]')
            ?.focus()
        }
      }}
    >
      {entry.kind === 'bot' ? (
        <BotResultPicture
          bot={entry.bot}
          home={entry.home}
          windowMarker={Boolean(markerWindowKey)}
        />
      ) : (
        <span className="mr-2 shrink-0">
          <BotGroupFaces
            faces={botGroupFaces(botGroupMemberBots(entry.group, bots), botRefKey)}
            className="size-8"
            slot={32}
          />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        {/* Paused reads in words and a muted color, not opacity, so its marks keep full contrast. */}
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              'min-w-0 text-[13px] leading-5 font-medium',
              nameRanges.length > 0 ? 'line-clamp-2 wrap-anywhere' : 'truncate',
              paused ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            <BotSearchMarkedText text={name} ranges={nameRanges} />
          </span>
          {markerWindowKey ? (
            <span className="ml-auto flex shrink-0 items-center">
              <WindowMarkerBadge windowKey={markerWindowKey} variant="icon" focusable={false} />
            </span>
          ) : null}
        </span>
        {hostBadge || paused || detail ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            {hostBadge ? <BotHostOriginBadge badge={hostBadge} /> : null}
            {paused || detail ? (
              <span
                className={cn(
                  'min-w-0 flex-1',
                  snippet ? 'line-clamp-2 wrap-anywhere' : 'truncate'
                )}
              >
                {paused ? t('bots.row.paused', 'Paused') : null}
                {paused && detail ? ' · ' : null}
                {detail}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {enterTarget ? (
        <CornerDownLeft
          className="invisible ml-1 size-3.5 shrink-0 text-muted-foreground group-has-[input:focus]/bot-search:visible"
          aria-hidden
        />
      ) : null}
    </button>
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>
      <ContextMenuContent className={markerWindowKey ? 'w-56' : 'w-52'}>
        {entry.kind === 'bot' ? (
          <BotRowContextMenuBody
            bot={entry.bot}
            home={entry.home}
            windowKey={markerWindowKey}
            onRename={() => menuActions.onRename(entry.id)}
            onShare={
              menuActions.onShareBot
                ? () => menuActions.onShareBot?.(botSidebarEntryKey(entry.bot))
                : undefined
            }
          />
        ) : (
          <BotGroupContextMenuBody
            group={entry.group}
            home={entry.home}
            windowKey={markerWindowKey}
            onRename={() => menuActions.onRename(entry.id)}
            onManageMembers={() => menuActions.onManageGroupMembers(entry.group)}
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
})

function BotResultPicture({
  bot,
  home,
  windowMarker = false
}: {
  bot: Bot
  home: FolderWorkspace
  windowMarker?: boolean
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const status = foldBotStatus(
    useBotWorkspaceActivityStatus(folderWorkspaceKey(home.id)),
    bot.paused
  )
  const badge = {
    status: offline || status === 'inactive' ? null : status,
    sleeping: useBotAvatarBadgeSleeping(folderWorkspaceKey(home.id), status, bot.hostId)
  }
  return (
    <span
      data-window-marker-avatar={windowMarker ? '' : undefined}
      className={cn(
        'relative mr-2 shrink-0',
        !windowMarker && (bot.paused || offline) && 'opacity-60'
      )}
    >
      <BotAvatar
        bot={bot}
        className="size-8 rounded-md text-sm"
        style={botAvatarBadgeCutout(badge)}
      />
      <BotAvatarStatusBadge {...badge} />
    </span>
  )
}
