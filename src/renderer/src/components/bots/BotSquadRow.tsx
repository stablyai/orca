import React from 'react'
import { MessageSquare, Pencil, Trash2, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSquad } from '../../../../shared/bots/bot-squads'
import type { BotSquadSummary } from '../../../../shared/bots/bot-squad-layout'
import { AttentionDot } from './AttentionDot'
import { BotAvatar } from './BotAvatar'
import { BotFoldChevron } from './BotFoldChevron'

const MAX_COLLAPSED_FACES = 3

/** Collapsible Squad header row in the Bots sidebar: fold chevron, name, member count, and collapsed status summary. */
export function BotSquadRow({
  squad,
  folded,
  members,
  linkedGroup,
  summary,
  dragHandle = false,
  onToggleFold,
  onOpenSquadChat,
  onManageMembers,
  onRename,
  onDelete
}: {
  squad: BotSquad
  folded: boolean
  members: readonly Bot[]
  linkedGroup: BotGroup | null
  summary: BotSquadSummary
  dragHandle?: boolean
  onToggleFold: () => void
  onOpenSquadChat: () => void
  onManageMembers: () => void
  onRename: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasLinkedChat = linkedGroup !== null || Boolean(squad.groupKey)
  const canOpenChat = hasLinkedChat || members.length >= 2 || squad.memberKeys.length >= 2
  const chatActionLabel = hasLinkedChat
    ? t('bots.squads.openChat', 'Open Squad Chat')
    : t('bots.squads.startChat', 'Start Squad Chat')
  const toggleLabel = folded
    ? t('bots.squads.expand', 'Expand {{name}}', { name: squad.name })
    : t('bots.squads.collapse', 'Collapse {{name}}', { name: squad.name })

  const collapsedFaces = folded ? members.slice(0, MAX_COLLAPSED_FACES) : []

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-bot-squad-row={squad.id}
          data-project-group-header-drag-handle={dragHandle ? '' : undefined}
          className={cn(
            'group/squad-row relative mt-1 flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-sidebar-foreground transition-colors',
            'hover:bg-sidebar-accent/70'
          )}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            aria-expanded={!folded}
            aria-label={toggleLabel}
            onClick={onToggleFold}
          >
            <BotFoldChevron
              open={!folded}
              className="size-3.5 text-muted-foreground/80 group-hover/squad-row:text-foreground"
            />
            <span className="min-w-0 truncate text-xs font-semibold text-sidebar-foreground/90">
              {squad.name}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {summary.memberCount}
            </span>
            {folded && collapsedFaces.length > 0 ? (
              <span className="ml-0.5 flex shrink-0 items-center -space-x-1.5" aria-hidden="true">
                {collapsedFaces.map((bot) => (
                  <BotAvatar
                    key={`${bot.hostId}/${bot.id}`}
                    bot={bot}
                    className="size-4 rounded-full ring-1 ring-worktree-sidebar text-3xs"
                  />
                ))}
              </span>
            ) : null}
          </button>

          {/* Compact at-a-glance status when collapsed so attention-needed or running bots are never missed. */}
          {folded ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {summary.attentionCount > 0 ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-status-warning/15 px-1.5 py-0.5 text-3xs font-medium text-status-warning-text tabular-nums"
                  title={t('bots.squads.needsYouCount', '{{count}} needs you', {
                    count: summary.attentionCount
                  })}
                >
                  <AttentionDot />
                  {summary.attentionCount}
                </span>
              ) : null}
              {summary.workingCount > 0 ? (
                <span
                  className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground tabular-nums"
                  title={t('bots.squads.workingCount', '{{count}} working', {
                    count: summary.workingCount
                  })}
                >
                  <StatusIndicator status="working" showTooltip={false} aria-hidden />
                  <span>{summary.workingCount}</span>
                </span>
              ) : null}
              {summary.unreadCount > 0 && summary.attentionCount === 0 ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/75"
                  title={t('bots.squads.unreadCount', '{{count}} unread', {
                    count: summary.unreadCount
                  })}
                />
              ) : null}
            </div>
          ) : null}

          {canOpenChat ? (
            <span
              className={cn(
                '-ml-1 inline-flex h-5 w-0 shrink-0 overflow-hidden opacity-0 pointer-events-none',
                'group-hover/squad-row:ml-0 group-hover/squad-row:w-5 group-hover/squad-row:opacity-100 group-hover/squad-row:pointer-events-auto',
                'group-focus-within/squad-row:ml-0 group-focus-within/squad-row:w-5 group-focus-within/squad-row:opacity-100 group-focus-within/squad-row:pointer-events-auto'
              )}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    className="size-5 shrink-0"
                    aria-label={chatActionLabel}
                    onClick={(event) => {
                      event.stopPropagation()
                      onOpenSquadChat()
                    }}
                  >
                    <MessageSquare className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {chatActionLabel}
                </TooltipContent>
              </Tooltip>
            </span>
          ) : null}
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-52">
        {canOpenChat ? (
          <>
            <ContextMenuItem onSelect={onOpenSquadChat}>
              <MessageSquare className="size-3.5" />
              {chatActionLabel}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
        <ContextMenuItem onSelect={onManageMembers}>
          <Users className="size-3.5" />
          {t('bots.squads.manageMembers', 'Manage members…')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onRename}>
          <Pencil className="size-3.5" />
          {t('bots.squads.rename', 'Rename squad…')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 className="size-3.5" />
          {t('bots.squads.delete', 'Delete squad')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
