import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { BotChatStatusSlot, useBotChatLabel } from '@/components/bots/chats/BotChatOriginIcon'
import { BotNeedsYouBadge } from '@/components/bots/needs-you/BotNeedsYouBadge'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import type { ProjectBotChatRow } from '../listing/render-row'
import { getWorktreeVirtualRowTransform } from '../viewport/virtual-rows'
import { getWorktreeCardSurfaceInsetDirect } from './indentation'

function openProjectBotChatRow(
  bot: ProjectBotChatRow['bot'],
  chat: ProjectBotChatRow['chat']
): void {
  void import('@/components/bots/chats/bot-session-open').then(({ openWorkspaceChatRow }) => {
    openWorkspaceChatRow(bot, chat)
  })
}

function ProjectBotChatRowContent({ row }: { row: ProjectBotChatRow }): React.JSX.Element {
  const { bot, chat, isActive, groupDepth } = row
  const intlLocale = useIntlLocale()
  const now = useNow(60_000, chat.live === 'idle')
  const label = useBotChatLabel(chat, chat.title)
  const needsYouCount =
    chat.live === 'needs-you'
      ? Math.max(1, chat.running.filter((worker) => worker.state === 'needs-you').length)
      : chat.running.filter((worker) => worker.state === 'needs-you').length
  const surfaceInset = getWorktreeCardSurfaceInsetDirect(true, groupDepth)

  const handleOpen = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    openProjectBotChatRow(bot, chat)
  }

  return (
    <div style={{ paddingLeft: surfaceInset > 0 ? `${surfaceInset}px` : undefined }}>
      <div
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-current={isActive ? 'page' : undefined}
        data-project-bot-chat={chat.chatId}
        data-project-bot-id={bot.id}
        data-worktree-card-surface="true"
        data-worktree-card-v2=""
        data-worktree-card-active={isActive ? 'primary' : undefined}
        className={cn(
          'ml-1 flex h-7 w-[calc(100%-0.25rem)] min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
          !isActive && 'worktree-sidebar-card-hover'
        )}
        onClick={handleOpen}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            handleOpen(event)
          }
        }}
      >
        <BotChatStatusSlot chat={chat} />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-foreground',
            (chat.unread || chat.unseen || isActive) && 'font-semibold'
          )}
        >
          {chat.title}
        </span>
        {needsYouCount > 0 ? (
          <BotNeedsYouBadge count={needsYouCount} className="mr-0 shrink-0" />
        ) : chat.live === 'idle' ? (
          <span className="shrink-0 text-3xs leading-none tabular-nums text-muted-foreground/70">
            {formatUiShortTimeAgo(chat.lastActiveAt, intlLocale, now)}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export function renderProjectBotChatVirtualRow({
  row,
  vItem,
  measureVirtualRowElement
}: {
  row: ProjectBotChatRow
  vItem: VirtualItem
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-index={vItem.index}
      ref={measureVirtualRowElement}
      className="absolute left-0 right-0 top-0 pb-1"
      style={{ transform: getWorktreeVirtualRowTransform(vItem.start, 0) }}
    >
      <ProjectBotChatRowContent row={row} />
    </div>
  )
}
