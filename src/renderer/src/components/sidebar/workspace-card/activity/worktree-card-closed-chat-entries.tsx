// The card list's side of closed chats: their places among the open roots, and the row that unfolds them.
import React, { useCallback, useMemo } from 'react'
import { ChevronDown, CircleSlash } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { worktreeAgentRowPlacedAt } from '@/store/slices/agent-status/projection/worktree-agent-row-order'
import type { AgentSessionClosedChat } from '#shared/agent-session/agent-session-wire'
import { useAgentPresentation } from './useWorktreeAgentRows'
import {
  arrangeWorktreeAgentList,
  SHOWN_CLOSED_CHATS,
  type WorktreeAgentListItem
} from './worktree-card-closed-chat-list'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { ClosedChatRow } from './worktree-card-closed-chat-row'

/** Null when no closed chat is listed, so the open rows need no arranging. */
export function useCardClosedChatList(
  worktreeId: string,
  roots: readonly string[],
  closed: readonly AgentSessionClosedChat[],
  showAll: boolean
): ReturnType<typeof arrangeWorktreeAgentList> | null {
  // A string, so a row update re-arranges only when a root's place actually moved.
  const places = useAgentPresentation(
    `list\0${worktreeId}`,
    useCallback(
      (projection) =>
        closed.length
          ? roots
              .map((key) => {
                const row = projection.row(key)
                return row ? worktreeAgentRowPlacedAt(row) : 0
              })
              .join(' ')
          : '',
      [roots, closed]
    )
  )
  return useMemo(() => {
    if (closed.length === 0) {
      return null
    }
    const placedAt = places.split(' ').map(Number)
    const list = arrangeWorktreeAgentList(
      roots.map((paneKey, index) => ({ paneKey, placedAt: placedAt[index] })),
      closed,
      showAll
    )
    return list.closedCount > 0 ? list : null
  }, [roots, closed, places, showAll])
}

const stop = (event: React.SyntheticEvent): void => event.stopPropagation()

export function ClosedChatsFoldRow({
  foldedCount,
  expanded,
  onToggle,
  detailed
}: {
  /** How many the fold hides while closed. */
  foldedCount: number
  expanded: boolean
  onToggle: () => void
  detailed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      draggable={false}
      className={cn(
        'worktree-agent-row-hover flex h-6 min-w-0 items-center gap-1 rounded-sm text-left text-[11px] leading-none',
        detailed ? '-ml-1 w-[calc(100%+0.25rem)] pr-2 pl-1' : 'w-full px-1',
        // Meta, not a chat: the trail tone keeps it from reading as a row name.
        'text-muted-foreground/65 tabular-nums focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring focus-visible:outline-none'
      )}
      role="treeitem"
      aria-level={1}
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation()
        }
      }}
      onMouseDown={stop}
      onPointerDown={stop}
      onDragStart={stop}
    >
      <span className="inline-flex size-2.5 shrink-0 items-center justify-center opacity-60">
        <CircleSlash className="size-2.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">
        {expanded
          ? t('components.sidebar.closedChats.showFewer', 'Show fewer')
          : t('components.sidebar.closedChats.showMore', 'Show {{count}} more closed', {
              count: foldedCount,
              defaultValue_one: 'Show {{count}} more closed'
            })}
      </span>
      <ChevronDown
        className={cn(
          'size-3 shrink-0 text-muted-foreground/60 transition-transform duration-150',
          !expanded && '-rotate-90'
        )}
        aria-hidden
      />
    </button>
  )
}

export function WorktreeCardConversationList({
  items,
  worktreeId,
  executionHostId,
  compact,
  closedCount,
  expanded,
  onToggle,
  renderOpen
}: {
  items: readonly WorktreeAgentListItem[]
  worktreeId: string
  executionHostId?: ExecutionHostId
  compact: boolean
  closedCount: number
  expanded: boolean
  onToggle: () => void
  renderOpen: (paneKey: string) => React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {items.map((item) =>
        item.kind === 'open' ? (
          renderOpen(item.paneKey)
        ) : (
          <div
            key={`closed:${item.chat.sessionId}`}
            className={compact ? 'ms-2 min-w-0' : undefined}
          >
            <ClosedChatRow
              worktreeId={worktreeId}
              executionHostId={executionHostId ?? LOCAL_EXECUTION_HOST_ID}
              chat={item.chat}
              detailed={!compact}
            />
          </div>
        )
      )}
      {closedCount > SHOWN_CLOSED_CHATS ? (
        <div className={compact ? 'ms-2 min-w-0' : undefined}>
          <ClosedChatsFoldRow
            foldedCount={closedCount - SHOWN_CLOSED_CHATS}
            expanded={expanded}
            onToggle={onToggle}
            detailed={!compact}
          />
        </div>
      ) : null}
    </>
  )
}
