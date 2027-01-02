import React, { useCallback, useMemo, useRef } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { BotChatStatusSlot, useBotChatLabel } from '@/components/bots/chats/BotChatOriginIcon'
import {
  BotChatContextMenu,
  BotChatMoreButton,
  botChatHasMenu
} from '@/components/bots/chat-tree/BotChatRowMenu'
import { ChatsReadNote, useBotChatPress } from '@/components/bots/chat-tree/BotChatRowControls'
import { chatTreeRead } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { useBotUsageLimitStops } from '@/components/bots/core/use-bot-usage-limit-stops'
import { BotNeedsYouBadge } from '@/components/bots/needs-you/BotNeedsYouBadge'
import { needsYouLabel } from '@/components/bots/needs-you/needs-you-label'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from '@/components/bots/sidebar/rows/BotRowText'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { selectDrawsWorktreeCardV2 } from '@/store/appearance/worktree-card-style'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  chatFoldSummary,
  chatRunningCount,
  type BotChatTreeWorker
} from '#shared/bots/chat-tree/bot-chat-tree'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ProjectBotChatRow, ProjectBotReadErrorRow } from '../listing/render-row'
import { getWorktreeVirtualRowTransform } from '../viewport/virtual-rows'
import { getWorktreeCardSurfaceInsetDirect } from './indentation'
import { getWorktreeOptionId } from './option-dom'

function openProjectBotChatRow(
  bot: ProjectBotChatRow['bot'],
  chat: ProjectBotChatRow['chat']
): void {
  void import('@/components/bots/chats/bot-session-open').then(({ openWorkspaceChatRow }) => {
    openWorkspaceChatRow(bot, chat)
  })
}

function restoreFocusAfterProjectBotChatUnmount(
  sidebar: HTMLElement | null,
  botId: string,
  chatId: string
): void {
  if (!sidebar?.isConnected) {
    return
  }
  queueMicrotask(() => {
    if (!sidebar.isConnected) {
      return
    }
    const active = document.activeElement
    if (active && active !== document.body && sidebar.contains(active)) {
      return
    }
    const selector = `[data-project-bot-chat][data-project-bot-id="${CSS.escape(botId)}"]`
    const siblings = [...sidebar.querySelectorAll<HTMLElement>(selector)].filter(
      (element) => element.dataset.projectBotChat !== chatId
    )
    const fallback =
      siblings.at(-1) ??
      sidebar.querySelector<HTMLElement>(`[data-project-bot-header="${CSS.escape(botId)}"]`)
    fallback?.focus()
  })
}

function ProjectBotChatRowContent({ row }: { row: ProjectBotChatRow }): React.JSX.Element {
  const { bot, chat, isActive, groupDepth } = row
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const v2ActivePaint = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsWorktreeCardV2
  )
  const { highlight } = useBotChatPress(bot, chat.chatId)
  const down = useBotHostDown(bot.hostId)
  const confirmedOthers = useConfirmedBotOthersWorkScope(bot)
  const others = down ? null : confirmedOthers
  const homeWorkspaceId = useMemo(
    () => folderWorkspaceKey(bot.folderWorkspaceId),
    [bot.folderWorkspaceId]
  )
  const stopWorkspaces = useMemo(() => [homeWorkspaceId], [homeWorkspaceId])
  const stops = useBotUsageLimitStops(bot, stopWorkspaces)
  const stop = useMemo(
    () =>
      stops.find(
        (entry) =>
          entry.sessionId === chat.chatId ||
          (chat.liveSessionId !== undefined && entry.sessionId === chat.liveSessionId)
      ) ?? null,
    [stops, chat.chatId, chat.liveSessionId]
  )

  const title = chat.title || t('bots.chats.untitled', 'New chat')
  const waiting = useMemo(() => {
    if (!others) {
      const workerWaits = chat.running.filter((worker) => worker.state === 'needs-you').length
      return Number(chat.live === 'needs-you') + workerWaits
    }
    const isTheirs = ({ paneKey, dispatchId, worktreeId, hostId }: BotChatTreeWorker): boolean =>
      (paneKey !== undefined && others.hasPane(paneKey)) ||
      (dispatchId !== undefined && others.hasDispatch(dispatchId)) ||
      (worktreeId !== undefined &&
        others.hasWorkspace(worktreeId, normalizeExecutionHostId(hostId) ?? undefined, bot.hostId))
    const workers = chat.running.filter(
      (worker) => worker.state === 'needs-you' && !isTheirs(worker)
    ).length
    const asks = chat.live === 'needs-you' && !others.hasChat(chat.chatId)
    return Number(asks) + workers
  }, [others, chat.running, chat.live, chat.chatId, bot.hostId])
  const running = chatRunningCount(chat)
  const beside = useNowSnapshot(
    60_000,
    (now) =>
      running > 0
        ? chatFoldSummary(t, { waiting: 0, running })
        : chat.live !== 'replying' && chat.lastActiveAt > 0
          ? formatUiShortTimeAgo(chat.lastActiveAt, intlLocale, now)
          : null,
    running === 0 && chat.live !== 'replying' && chat.lastActiveAt > 0
  )
  const baseLabel = useBotChatLabel(
    chat.live === 'needs-you' ? { ...chat, live: 'idle' } : chat,
    title
  )
  const label = [baseLabel, waiting > 0 ? needsYouLabel(t, waiting) : null, beside]
    .filter(Boolean)
    .join(' · ')
  const surfaceInset = getWorktreeCardSurfaceInsetDirect(true, groupDepth)

  const hadFocusRef = useRef(false)
  const rowRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        return
      }
      const sidebar = node.closest<HTMLElement>('[data-worktree-sidebar]')
      return () => {
        if (hadFocusRef.current || node.matches(':focus-within')) {
          hadFocusRef.current = false
          restoreFocusAfterProjectBotChatUnmount(sidebar, bot.id, chat.chatId)
        }
      }
    },
    [bot.id, chat.chatId]
  )

  const openNow = (): void => {
    if (isActive) {
      highlight()
    }
    openProjectBotChatRow(bot, chat)
  }

  const handleOpen = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    openNow()
  }

  return (
    <div style={{ paddingLeft: surfaceInset > 0 ? `${surfaceInset}px` : undefined }}>
      <BotChatContextMenu bot={bot} chat={chat} onOpen={openNow}>
        <div
          id={getWorktreeOptionId(row.key)}
          ref={rowRef}
          role="button"
          tabIndex={0}
          aria-label={label}
          aria-current={isActive ? 'page' : undefined}
          data-project-bot-chat={chat.chatId}
          data-project-bot-id={bot.id}
          data-worktree-card-surface="true"
          data-worktree-card-v2-active-paint={v2ActivePaint ? '' : undefined}
          data-worktree-card-active={isActive ? 'primary' : undefined}
          className={cn(
            'group/bot-chat ml-1 flex h-7 w-[calc(100%-0.25rem)] min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-lg border border-transparent pl-2 text-xs text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
            BOT_ROW_END_CLASS_NAME.line,
            !isActive && 'worktree-sidebar-card-hover'
          )}
          onFocus={() => {
            hadFocusRef.current = true
          }}
          onBlur={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              hadFocusRef.current = false
            }
          }}
          onClick={handleOpen}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              handleOpen(event)
            }
          }}
        >
          <BotChatStatusSlot chat={chat} stop={stop} />
          <BotRowText
            value={waiting > 0 && running === 0 ? null : beside}
            badge={waiting > 0 ? <BotNeedsYouBadge count={waiting} /> : null}
            menu={
              botChatHasMenu(chat) ? (
                <BotChatMoreButton
                  bot={bot}
                  chat={chat}
                  onOpen={openNow}
                  className="opacity-100 -mr-1.25"
                />
              ) : null
            }
          >
            <span
              className={cn(
                'min-w-0 truncate text-foreground',
                (chat.unread || isActive) && 'font-semibold'
              )}
            >
              {title}
            </span>
          </BotRowText>
        </div>
      </BotChatContextMenu>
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

export function renderProjectBotReadErrorVirtualRow({
  row,
  vItem,
  measureVirtualRowElement
}: {
  row: ProjectBotReadErrorRow
  vItem: VirtualItem
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  const surfaceInset = getWorktreeCardSurfaceInsetDirect(true, row.groupDepth)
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
      <div style={{ paddingLeft: surfaceInset > 0 ? `${surfaceInset}px` : undefined }}>
        <ChatsReadNote
          hostId={row.bot.hostId}
          retry={() => chatTreeRead.request({ hostId: row.bot.hostId, id: row.bot.id })}
          sidebar
        />
      </div>
    </div>
  )
}
