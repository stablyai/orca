import React, { useCallback, useState } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Eye,
  FolderGit2,
  GitBranch,
  History,
  MessageSquarePlus,
  Play,
  Trash2
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'
import {
  continueArchivedWorktreeChat,
  getArchivedChatTargetAvailability
} from './archived-chat-resume'
import type { VirtualItem } from '@tanstack/react-virtual'
import { getVirtualRowTransform } from '@/components/sidebar/worktree-list/viewport/virtual-rows'
import type { ArchivedChatItemRow, ArchivedChatsToggleRow } from './inject-archived-chat-rows'
import type { ArchivedWorktreeChatResumeTargetMode } from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'

export const ArchivedChatsToggleRowView = React.memo(function ArchivedChatsToggleRowView({
  row
}: {
  row: ArchivedChatsToggleRow
}): React.JSX.Element {
  const t = useTranslate()
  const toggleGroupExpanded = useArchivedWorktreeChatsStore((s) => s.toggleGroupExpanded)
  const indentPx = 10 + row.groupDepth * 12

  return (
    <div className="px-1.5 py-0.5">
      <button
        type="button"
        onClick={() => toggleGroupExpanded(row.groupKey)}
        aria-expanded={row.expanded}
        style={{ paddingLeft: indentPx }}
        className={cn(
          'flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs font-medium',
          'text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
        )}
      >
        {row.expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <Archive className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">
          {t('archivedWorktreeChats.sidebar.groupTitle', 'Archived chats')}
        </span>
        <span className="ml-auto shrink-0 rounded-full bg-sidebar-accent/70 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
          {row.count}
        </span>
      </button>
    </div>
  )
})

export const ArchivedChatItemRowView = React.memo(function ArchivedChatItemRowView({
  row
}: {
  row: ArchivedChatItemRow
}): React.JSX.Element {
  const t = useTranslate()
  const openPreview = useArchivedWorktreeChatsStore((s) => s.openPreview)
  const removeEntry = useArchivedWorktreeChatsStore((s) => s.removeEntry)
  const isPreviewOpen = useArchivedWorktreeChatsStore((s) => s.previewEntryId === row.entry.id)
  const { entry } = row
  const [renderedAt] = useState(() => Date.now())
  const indentPx = 22 + row.groupDepth * 12
  const relativeArchived = formatUiRelativeTime(entry.archivedAt - renderedAt)

  const handleContinue = useCallback(
    (mode: ArchivedWorktreeChatResumeTargetMode) => {
      void continueArchivedWorktreeChat(entry, mode)
    },
    [entry]
  )

  const availability = getArchivedChatTargetAvailability(entry)

  return (
    <div className="px-1.5 py-0.5">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            data-current={isPreviewOpen ? 'true' : undefined}
            onClick={() => openPreview(entry.id)}
            title={entry.title}
            style={{ paddingLeft: indentPx }}
            className={cn(
              'group flex h-11 w-full items-center gap-2 rounded-md pr-2 text-left transition-colors',
              'hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              isPreviewOpen && 'bg-sidebar-accent'
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted/60">
              <AgentTypeIcon agentType={entry.agent} size={13} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-medium text-sidebar-foreground">
                  {entry.title}
                </span>
                {entry.lastResumedAt ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border bg-muted/60 px-1.5 py-px text-3xs font-medium text-muted-foreground"
                    title={t('archivedWorktreeChats.sidebar.resumedBadgeTitle', 'Continued before')}
                  >
                    <History className="size-2.5" />
                    {t('archivedWorktreeChats.sidebar.resumedBadge', 'Resumed')}
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                {entry.originBranch ? (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono">
                    <GitBranch className="size-2.5 shrink-0" />
                    <span className="truncate">{entry.originBranch}</span>
                  </span>
                ) : (
                  <span className="truncate">{entry.originWorktreeName}</span>
                )}
                <span aria-hidden="true">·</span>
                <span className="shrink-0 tabular-nums">{relativeArchived}</span>
              </div>
            </div>
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-56">
          <ContextMenuItem onSelect={() => openPreview(entry.id)}>
            <Eye className="size-4" />
            {t('archivedWorktreeChats.menu.viewHistory', 'View history')}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <MessageSquarePlus className="size-4" />
              {t('archivedWorktreeChats.menu.continueChat', 'Continue chat')}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-56">
              <ContextMenuItem
                disabled={!availability.canUseNewWorktree}
                onSelect={() => handleContinue('new-worktree')}
              >
                <GitBranch className="size-4" />
                {t(
                  'archivedWorktreeChats.resume.inNewWorktreeDefault',
                  'In new worktree (default)'
                )}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={!availability.canUsePrimaryWorktree}
                onSelect={() => handleContinue('primary-worktree')}
              >
                <FolderGit2 className="size-4" />
                {t('archivedWorktreeChats.resume.inPrimaryWorkspace', 'In primary workspace')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={!availability.canUseCurrentWorktree}
                onSelect={() => handleContinue('current-worktree')}
              >
                <Play className="size-4" />
                {t('archivedWorktreeChats.resume.inCurrentWorktree', 'In current worktree')}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={() => removeEntry(entry.id)}>
            <Trash2 className="size-4" />
            {t('archivedWorktreeChats.menu.removeFromArchive', 'Remove from archive')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
})

export function renderArchivedChatVirtualRow({
  row,
  vItem,
  measureVirtualRowElement
}: {
  row: ArchivedChatsToggleRow | ArchivedChatItemRow
  vItem: VirtualItem
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-virtual-row-start={vItem.start}
      data-index={vItem.index}
      ref={measureVirtualRowElement}
      className="absolute left-0 right-0 top-0"
      style={{ transform: getVirtualRowTransform(vItem.start) }}
    >
      {row.type === 'archived-chats-toggle' ? (
        <ArchivedChatsToggleRowView row={row} />
      ) : (
        <ArchivedChatItemRowView row={row} />
      )}
    </div>
  )
}
