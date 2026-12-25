import type React from 'react'
import { ChevronDown } from 'lucide-react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import type { BotChatFold, BotChatTreeChat } from '#shared/bots/bot-chat-tree'
import {
  isSidebarChatNodeOpen,
  type BotSidebarChatHierarchyNode
} from '#shared/bots/chats/bot-chat-hierarchy'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import type {
  BotSidebarChatTrailing,
  BotSidebarChatView
} from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'
import type { BotWorkerLines } from '../work/use-bot-worker-lines'
import { BotChatStatusSlot } from '../chats/BotChatOriginIcon'
import { useBotChatAsks } from '../chats/use-bot-chat-asks'
import { BotNeedsYouBadge } from '../needs-you/BotNeedsYouBadge'
import { BotWorkerPaging } from '../work/BotWorkerPaging'
import { useBotChatPress } from '../chat-tree/BotChatRowControls'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from './rows/BotRowText'
import {
  BotChatContextMenu,
  BotChatMoreButton,
  BotChatNewSubchatButton,
  botChatHasMenu
} from '../BotChatRowMenu'
import { openBotSession } from '../bot-session-open'
import { olderRowView } from './BotSidebarOlderChats'
import type { BotChatHierarchyDragController } from './use-bot-chat-hierarchy-drag'

export function hierarchyShowsChat<T>(
  node: BotSidebarChatHierarchyNode<T>,
  chatId: string,
  foldById: ReadonlyMap<string, BotChatFold | undefined>,
  folded: boolean
): boolean {
  if (node.view.chat.chatId === chatId) {
    return true
  }
  if (folded || !isSidebarChatNodeOpen(node, foldById.get(node.view.chat.chatId))) {
    return false
  }
  return node.children.some((child) => hierarchyShowsChat(child, chatId, foldById, false))
}

export function hierarchyEveryChatIn<T>(
  node: BotSidebarChatHierarchyNode<T>,
  chatIds: ReadonlySet<string>
): boolean {
  return (
    chatIds.has(node.view.chat.chatId) &&
    node.children.every((child) => hierarchyEveryChatIn(child, chatIds))
  )
}

export function findFoldedAncestorChatIds<T>(
  roots: readonly BotSidebarChatHierarchyNode<T>[],
  targetChatId: string | null,
  foldById: ReadonlyMap<string, BotChatFold | undefined>
): string[] {
  if (!targetChatId) {
    return []
  }
  const walk = (node: BotSidebarChatHierarchyNode<T>): string[] | null => {
    if (node.view.chat.chatId === targetChatId) {
      return []
    }
    for (const child of node.children) {
      const found = walk(child)
      if (found !== null) {
        return isSidebarChatNodeOpen(node, foldById.get(node.view.chat.chatId))
          ? found
          : [node.view.chat.chatId, ...found]
      }
    }
    return null
  }
  for (const root of roots) {
    const found = walk(root)
    if (found !== null) {
      return found
    }
  }
  return []
}

export function visibleNodeWorkers<T>(
  node: BotSidebarChatHierarchyNode<T>,
  foldById: ReadonlyMap<string, BotChatFold | undefined>
): T[] {
  const open = isSidebarChatNodeOpen(node, foldById.get(node.view.chat.chatId))
  if (!open) {
    return []
  }
  // Matches the sidebar JSX order: child chat subtrees render above the parent chat's own workers.
  return [
    ...node.children.flatMap((child) => visibleNodeWorkers(child, foldById)),
    ...node.view.lines
  ]
}

function mergedNodeTrailing<T>(
  node: BotSidebarChatHierarchyNode<T>,
  view: BotSidebarChatView<T>,
  collapsedParent: boolean
): BotSidebarChatTrailing | null {
  if (!collapsedParent || (node.descendantWaiting === 0 && node.descendantRunning === 0)) {
    return view.trailing
  }
  const own = view.trailing?.kind === 'summary' ? view.trailing.counts : { waiting: 0, running: 0 }
  return {
    kind: 'summary',
    counts: {
      waiting: own.waiting + node.descendantWaiting,
      running: own.running + node.descendantRunning
    }
  }
}

export function BotSidebarChat({
  bot,
  node,
  allChats,
  foldById,
  folded,
  frontEntityId,
  onOlderFocus,
  workerLines,
  others,
  lineageChildrenByParentIdentity,
  drag,
  onStep,
  onOpen
}: {
  bot: Bot
  node: BotSidebarChatHierarchyNode<Worktree>
  allChats: readonly BotChatTreeChat[]
  foldById: ReadonlyMap<string, BotChatFold | undefined>
  /** Listed under "Hide older". */
  folded: boolean
  /** The chat id whose tab is currently in front of the bot's home. */
  frontEntityId: string | null
  /** The row's chat id when focus enters a listed older row (or its menu), null when it leaves. */
  onOlderFocus: (chatId: string | null) => void
  workerLines: BotWorkerLines
  others: BotOthersWorkScope | null
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  drag: BotChatHierarchyDragController
  onStep: (chatId: string, steps: number) => void
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const view = folded ? olderRowView(node.view) : node.view
  const { chat, lines, paging, steps } = view
  const hasChildren = !folded && node.children.length > 0
  const foldable = hasChildren || view.foldable
  const open = !folded && isSidebarChatNodeOpen(node, foldById.get(chat.chatId))
  const collapsedParent = hasChildren && !open
  const active = frontEntityId === chat.chatId
  const rolledUpUnread = collapsedParent && node.descendantUnread
  const rowDrag = drag.getRowBinding(chat)
  const { toggle, highlight } = useBotChatPress(bot, chat.chatId)
  const title = chat.origin === 'home' ? t('bots.chats.home', 'Home Chat') : chat.title
  const mergedView = collapsedParent
    ? { ...view, trailing: mergedNodeTrailing(node, view, collapsedParent) }
    : view
  const { waiting, running, beside, label } = useBotChatAsks(bot, mergedView, title, others)
  const childCountLabel = hasChildren
    ? t('bots.chats.subchatCount', '{{count}} subchats', {
        count: node.descendantCount,
        defaultValue_one: '{{count}} subchat'
      })
    : null
  // A press only switches to the chat; only the chevron shows or hides its children/workers.
  const pressRow = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    if (active) {
      highlight()
    }
    if (chat.origin === 'home') {
      void openBotHomeTab(bot)
    } else {
      openBotSession(bot, chat.chatId)
    }
  }

  return (
    <div
      className="flex flex-col gap-1"
      data-bot-sidebar-older-chat={folded ? '' : undefined}
      onFocus={folded ? () => onOlderFocus(chat.chatId) : undefined}
      onBlur={folded ? () => onOlderFocus(null) : undefined}
    >
      <BotChatContextMenu
        bot={bot}
        chat={chat}
        allChats={allChats}
        onOpen={() => pressRow({ detail: 1 })}
      >
        {/* Its label names the slot's kind and state. */}
        <div
          role="button"
          data-bot-sidebar-chat={chat.chatId}
          data-bot-chat-dragging={rowDrag.isDragging ? '' : undefined}
          data-bot-chat-drop-target={rowDrag.dropKind ?? undefined}
          draggable={rowDrag.draggable}
          aria-label={[
            label,
            childCountLabel,
            rolledUpUnread ? t('bots.chats.unread', 'Unread') : null
          ]
            .filter(Boolean)
            .join(' · ')}
          // The chat whose tab is in front reads as the current row, as the open workspace's does.
          aria-current={active ? 'true' : undefined}
          tabIndex={0}
          aria-expanded={foldable ? open : undefined}
          className={cn(
            'group/bot-chat relative flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-1 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
            BOT_ROW_END_CLASS_NAME.line,
            active && 'bg-sidebar-accent',
            rowDrag.isDragging && 'opacity-50',
            rowDrag.dropKind === 'nest' && 'bg-sidebar-accent ring-1 ring-inset ring-primary/80'
          )}
          onClick={pressRow}
          onDragStart={rowDrag.onDragStart}
          onDragEnd={rowDrag.onDragEnd}
          onDragOver={rowDrag.onDragOver}
          onDragLeave={rowDrag.onDragLeave}
          onDrop={rowDrag.onDrop}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              pressRow(event)
            }
          }}
        >
          {hasChildren ? (
            <button
              type="button"
              draggable={false}
              data-bot-chat-hierarchy-toggle={chat.chatId}
              aria-expanded={open}
              aria-label={
                open
                  ? t('bots.chats.fold', 'Fold {{name}}', { name: title })
                  : t('bots.chats.unfold', 'Unfold {{name}}', { name: title })
              }
              className="absolute top-1/2 -left-3.5 flex size-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              onClick={(event) => {
                event.stopPropagation()
                toggle(open)
              }}
              onDragStart={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <ChevronDown
                aria-hidden
                className={cn('size-3 transition-transform', !open && '-rotate-90')}
              />
            </button>
          ) : null}
          <BotChatStatusSlot chat={chat} />
          <BotRowText
            value={waiting && !running ? null : beside}
            badge={waiting ? <BotNeedsYouBadge count={waiting} /> : null}
            fold={
              !hasChildren && foldable ? { open, name: title, onToggle: () => toggle(open) } : null
            }
            menu={
              botChatHasMenu(chat) ? (
                <span
                  className={cn(
                    'flex items-center gap-0.5',
                    (hasChildren || !foldable) && '-mr-1.25'
                  )}
                >
                  <BotChatNewSubchatButton bot={bot} chat={chat} />
                  <BotChatMoreButton
                    bot={bot}
                    chat={chat}
                    allChats={allChats}
                    onOpen={() => pressRow({ detail: 1 })}
                    // The line shows it, with the chevron.
                    className="opacity-100"
                  />
                </span>
              ) : null
            }
          >
            <span
              className={cn(
                'min-w-0 truncate text-foreground',
                (chat.unread || rolledUpUnread || active) && 'font-semibold'
              )}
            >
              {title}
            </span>
            {hasChildren ? (
              <span
                data-bot-chat-child-count={node.descendantCount}
                className="inline-flex shrink-0 items-center gap-1 rounded bg-sidebar-accent/80 px-1 text-[10px] leading-[14px] font-medium text-muted-foreground tabular-nums"
              >
                {node.descendantCount}
                {rolledUpUnread ? (
                  <span
                    data-bot-chat-child-unread=""
                    className="size-1.5 rounded-full bg-primary"
                    aria-hidden
                  />
                ) : null}
              </span>
            ) : null}
          </BotRowText>
        </div>
      </BotChatContextMenu>
      {open && hasChildren ? (
        <div
          data-bot-chat-children={chat.chatId}
          className="ml-2.5 flex flex-col gap-0.5 border-l border-sidebar-border/70 pl-3.5"
        >
          {node.children.map((child) => (
            <BotSidebarChat
              key={child.view.chat.chatId}
              bot={bot}
              node={child}
              allChats={allChats}
              foldById={foldById}
              folded={false}
              frontEntityId={frontEntityId}
              onOlderFocus={onOlderFocus}
              workerLines={workerLines}
              others={others}
              lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
              drag={drag}
              onStep={onStep}
              onOpen={onOpen}
            />
          ))}
        </div>
      ) : null}
      {open && lines.length > 0 ? (
        <div className="-ml-1 flex flex-col gap-1">
          <AttachedWorktreeCards
            roots={lines}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            compactLine
            lineOwnerHostId={bot.hostId}
            {...workerLines}
            onOpen={onOpen}
          />
          {paging || steps > 0 ? (
            <BotWorkerPaging
              lines={lines}
              paging={paging}
              steps={steps}
              onStep={(nextSteps) => onStep(chat.chatId, nextSteps)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
