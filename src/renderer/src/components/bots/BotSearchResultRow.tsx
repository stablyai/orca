import React, { memo, useMemo, useState } from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotWorkspaceActivityStatus } from './use-bot-home-status'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-surface'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useBotPairedServerAsk } from '@/lib/bot-catalog'
import { botHostDownText } from './BotRowActivityLine'
import {
  WINDOW_MARKER_ROW_SURFACE_CLASS_NAME,
  WindowMarkerBadge
} from '@/components/window-ownership/WindowMarkerBadge'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { foldBotStatus } from '../../../../shared/bots/bot-row-status'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import {
  botPurposeSnippet,
  splitBotSearchText,
  type BotSearchMatch,
  type BotSearchRange
} from '../../../../shared/bots/bot-sidebar-search'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from './bot-avatar-status-badge'
import { BotAvatar } from './BotAvatar'
import { BotSidebarRowPicture } from './BotSidebarRow'
import { BotGroupFaces } from './BotGroupFaces'
import { BotGroupContextMenuBody, BotRowContextMenuBody } from './BotRowContextMenu'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotTeamShareDialogHost } from './team-share/BotTeamShareDialogHost'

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
const MARK_CLASS = 'rounded-[2px] bg-search-match/45 text-foreground dark:bg-search-match/25'

function Marked({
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
  purposeLine,
  botsById,
  onSelect,
  menuActions
}: {
  match: BotSearchMatch<BotSearchEntry>
  purposeLine: string | null
  botsById: ReadonlyMap<string, Bot>
  onSelect: (entry: BotSearchEntry) => void
  menuActions: BotSearchResultMenuActions
}): React.JSX.Element {
  const t = useTranslate()
  const ownershipIndex = useWindowOwnershipIndex()
  const { entry, nameRanges, purpose } = match
  const hostId = entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
  const down = useBotHostDown(hostId)
  const menuWindowKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorkspaceKey(entry.home.id),
    hostId,
    ownershipIndex
  )
  const markerWindowKey = entry.kind === 'bot' ? menuWindowKey : null
  const name = entry.kind === 'bot' ? entry.bot.name : entry.group.name
  const paused = entry.kind === 'bot' && entry.bot.paused
  const stateLabel = down
    ? botHostDownText(t, down)
    : paused
      ? t('bots.row.paused', 'Paused')
      : null
  const snippet = purpose ? botPurposeSnippet(purpose.text, purpose.ranges) : null
  const detail = snippet ? <Marked text={snippet.text} ranges={snippet.ranges} /> : purposeLine
  const trigger = (
    <button
      type="button"
      data-bot-search-result={entry.id}
      data-bot-window-marker={markerWindowKey ?? undefined}
      className={cn(
        WORKTREE_CARD_SURFACE_CLASS_NAME,
        // shrink-0: the results scroll rather than squash rows when the split caps their height.
        markerWindowKey ? WINDOW_MARKER_ROW_SURFACE_CLASS_NAME : 'worktree-sidebar-card-hover',
        'flex w-[calc(100%-0.25rem)] shrink-0 scroll-my-0.5 items-center pt-1.25 pb-1.5 pl-1.5 text-left',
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
          windowMarkerKey={markerWindowKey}
          offline={down !== null}
        />
      ) : (
        <span className="mr-2 shrink-0">
          <BotGroupFaces
            faces={botGroupFaces(botGroupMemberBots(entry.group, botsById), (bot) => bot.id)}
            className="size-8"
            slot={32}
          />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              'min-w-0 text-[13px] leading-5',
              nameRanges.length > 0 ? 'line-clamp-2 wrap-anywhere' : 'truncate',
              stateLabel ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            <Marked text={name} ranges={nameRanges} />
          </span>
          {markerWindowKey ? (
            <span className="ml-auto flex shrink-0 items-center">
              <WindowMarkerBadge windowKey={markerWindowKey} variant="icon" focusable={false} />
            </span>
          ) : null}
        </span>
        {stateLabel || detail ? (
          <span
            className={cn(
              'text-xs leading-4 text-muted-foreground',
              snippet ? 'line-clamp-2 wrap-anywhere' : 'truncate'
            )}
          >
            {stateLabel}
            {stateLabel && detail ? ' · ' : null}
            {detail}
          </span>
        ) : null}
      </span>
    </button>
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>
      <ContextMenuContent className={menuWindowKey ? 'w-56' : 'w-52'}>
        {entry.kind === 'bot' ? (
          <BotRowContextMenuBody
            bot={entry.bot}
            home={entry.home}
            windowKey={menuWindowKey}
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
            windowKey={menuWindowKey}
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
  windowMarkerKey,
  offline
}: {
  bot: Bot
  home: FolderWorkspace
  windowMarkerKey: string | null
  offline: boolean
}): React.JSX.Element {
  const workspaceId = folderWorkspaceKey(home.id)
  const activity = foldBotStatus(useBotWorkspaceActivityStatus(workspaceId), bot.paused)
  const status = useBotPairedServerAsk(bot) && !bot.paused ? 'permission' : activity
  const sleeping = useBotAvatarBadgeSleeping(workspaceId, status, bot.hostId, windowMarkerKey)
  const badge = { status: offline || status === 'inactive' ? null : status, sleeping }
  return (
    <BotSidebarRowPicture
      picture={<BotAvatar bot={bot} className="size-8 rounded-md text-sm" />}
      pictureClassName={!windowMarkerKey && (bot.paused || offline) ? 'opacity-60' : undefined}
      pictureStyle={botAvatarBadgeCutout(badge)}
      mark={<BotAvatarStatusBadge {...badge} />}
      windowMarker={Boolean(windowMarkerKey)}
    />
  )
}
