import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  SquareArrowOutUpRight,
  Trash2
} from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useRowKeyboardPreview } from '../worktree-list/navigation/sidebar-keyboard-cycle-state'
import {
  resolveStandaloneChatActionTarget,
  shouldRestoreRowFocusAfterRename,
  standaloneChatOpenActionKind,
  type InlineRenameExitReason
} from './standalone-chat-routing'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'
import type { StandaloneSidebarChatActions } from './use-standalone-chat-actions'

function useStandaloneChatHostLabel(
  hostId: StandaloneSidebarChat['hostId'],
  showHostLabel: boolean
): string | null {
  const t = useTranslate()
  const label = useAppStoreFieldsWhen(
    showHostLabel,
    EXECUTION_HOST_LABEL_FIELDS,
    (state) => selectExecutionHostDisplayLabel(state, hostId, { t }),
    ''
  )
  return showHostLabel && label ? label : null
}

function StandaloneChatStatusMark({
  status,
  unread
}: {
  status: StandaloneSidebarChat['status']
  unread: boolean
}): React.JSX.Element | null {
  if (status === 'needs-input') {
    return <AgentStateDot state="waiting" size="sm" title={null} />
  }
  if (status === 'working') {
    return <AgentStateDot state="working" size="sm" title={null} />
  }
  if (unread) {
    return (
      <span className="flex size-2.5 shrink-0 items-center justify-center" aria-hidden="true">
        <span className="size-1.5 rounded-full bg-unread" />
      </span>
    )
  }
  return null
}

function StandaloneChatMenuItems({
  chat,
  kind,
  actions,
  onStartRename
}: {
  chat: StandaloneSidebarChat
  kind: 'context' | 'dropdown'
  actions: StandaloneSidebarChatActions
  onStartRename: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const target = resolveStandaloneChatActionTarget(chat)
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator

  return (
    <>
      <Item onSelect={() => void actions.openChat(chat)}>
        <SquareArrowOutUpRight className="size-3.5" />
        {standaloneChatOpenActionKind(chat) === 'reopen'
          ? t('sidebar.standaloneChats.reopen', 'Reopen')
          : t('sidebar.standaloneChats.open', 'Open')}
      </Item>
      <Item onSelect={onStartRename}>
        <Pencil className="size-3.5" />
        {t('sidebar.standaloneChats.rename', 'Rename')}
      </Item>
      {target.canPin ? (
        <Item onSelect={() => void actions.togglePinChat(chat)}>
          {chat.isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
          {chat.isPinned
            ? t('sidebar.standaloneChats.unpin', 'Unpin')
            : t('sidebar.standaloneChats.pin', 'Pin')}
        </Item>
      ) : null}
      {target.canArchive ? (
        <Item onSelect={() => void actions.toggleArchiveChat(chat)}>
          {chat.isArchived ? (
            <ArchiveRestore className="size-3.5" />
          ) : (
            <Archive className="size-3.5" />
          )}
          {chat.isArchived
            ? t('sidebar.standaloneChats.unarchive', 'Unarchive')
            : t('sidebar.standaloneChats.archive', 'Archive')}
        </Item>
      ) : null}
      <Separator />
      <Item variant="destructive" onSelect={() => void actions.deleteChat(chat)}>
        <Trash2 className="size-3.5" />
        {t('sidebar.standaloneChats.delete', 'Delete chat')}
      </Item>
    </>
  )
}

function StandaloneChatInlineRename({
  initialTitle,
  onCommit,
  onCancel
}: {
  initialTitle: string
  onCommit: (nextTitle: string, reason: InlineRenameExitReason) => void
  onCancel: (reason: InlineRenameExitReason) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(initialTitle)
  const inputRef = useRef<HTMLInputElement>(null)
  const finishedRef = useRef(false)

  useEffect(() => {
    const input = inputRef.current
    if (!input) {
      return
    }
    input.focus({ preventScroll: true })
    input.select()
  }, [])

  const submit = (reason: InlineRenameExitReason): void => {
    if (finishedRef.current) {
      return
    }
    finishedRef.current = true
    onCommit(draft, reason)
  }

  const cancel = (reason: InlineRenameExitReason): void => {
    if (finishedRef.current) {
      return
    }
    finishedRef.current = true
    onCancel(reason)
  }

  return (
    <Input
      ref={inputRef}
      surface="inline"
      density="row"
      value={draft}
      aria-label={t('sidebar.standaloneChats.renameInputLabel', 'Rename chat')}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => submit('blur')}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          submit('enter')
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          cancel('escape')
        }
      }}
    />
  )
}

export const StandaloneChatRow = memo(function StandaloneChatRow({
  chat,
  showHostContext,
  actions
}: {
  chat: StandaloneSidebarChat
  showHostContext: boolean
  actions: StandaloneSidebarChatActions
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [renaming, setRenaming] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const rowButtonRef = useRef<HTMLButtonElement>(null)
  const restoreRowFocusRef = useRef(false)

  useLayoutEffect(() => {
    if (renaming || !restoreRowFocusRef.current) {
      return
    }
    restoreRowFocusRef.current = false
    rowButtonRef.current?.focus({ preventScroll: true })
  }, [renaming])
  const showHostLabel = showHostContext || chat.hostId !== LOCAL_EXECUTION_HOST_ID
  const hostLabel = useStandaloneChatHostLabel(chat.hostId, showHostLabel)
  const keyboardPreview = useRowKeyboardPreview(
    (preview) => preview.standaloneChatEntryKey === chat.key
  )
  const isHighlighted = keyboardPreview
    ? keyboardPreview.standaloneChatEntryKey === chat.key
    : chat.isActive
  const showTime = chat.lastActivityAt > 0
  const timestamp = useNowSnapshot(
    30_000,
    (now) => (showTime ? formatUiShortTimeAgo(chat.lastActivityAt, locale, now) : ''),
    showTime
  )

  const statusText =
    chat.status === 'needs-input'
      ? t('sidebar.standaloneChats.statusNeedsInput', 'Needs input')
      : chat.status === 'working'
        ? t('sidebar.standaloneChats.statusWorking', 'Working')
        : chat.unread
          ? t('sidebar.standaloneChats.statusUnread', 'Unread')
          : null

  const rowAriaLabel = [chat.title, hostLabel, statusText].filter(Boolean).join(', ')

  const commitRename = (nextTitle: string, reason: InlineRenameExitReason): void => {
    restoreRowFocusRef.current = shouldRestoreRowFocusAfterRename(reason)
    setRenaming(false)
    void actions.renameChat(chat, nextTitle)
  }

  const cancelRename = (reason: InlineRenameExitReason): void => {
    restoreRowFocusRef.current = shouldRestoreRowFocusAfterRename(reason)
    setRenaming(false)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-standalone-chat-key={chat.key}
          data-standalone-chat-host={chat.hostId}
          data-current={isHighlighted || undefined}
          className={cn(
            'group/standalone-chat worktree-agent-row-hover relative rounded-md text-[13px]',
            isHighlighted && 'bg-worktree-sidebar-accent',
            chat.isArchived && 'opacity-75'
          )}
        >
          {/* Full-row button stays a sibling of the trailing menu button so interactive controls never nest. */}
          {!renaming ? (
            <button
              ref={rowButtonRef}
              type="button"
              aria-current={chat.isActive ? 'page' : undefined}
              aria-label={rowAriaLabel}
              onClick={() => void actions.openChat(chat)}
              onDoubleClick={(event) => {
                event.preventDefault()
                setRenaming(true)
              }}
              className="absolute inset-0 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
            />
          ) : null}

          <div
            className={cn(
              'relative flex items-center gap-1.5 py-1.5 pl-2.5 pr-1.5',
              !renaming && 'pointer-events-none'
            )}
          >
            <span
              aria-hidden="true"
              className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
            >
              {chat.agentType ? (
                <AgentTypeIcon agentType={chat.agentType} size={14} />
              ) : (
                <MessageSquare className="size-3.5" />
              )}
            </span>

            <div className="min-w-0 flex-1">
              {renaming ? (
                <StandaloneChatInlineRename
                  initialTitle={chat.title}
                  onCommit={commitRename}
                  onCancel={cancelRename}
                />
              ) : (
                <div className="flex min-w-0 items-center gap-1">
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate',
                      chat.unread
                        ? 'font-medium text-foreground'
                        : chat.isActive
                          ? 'text-foreground'
                          : 'text-foreground/75'
                    )}
                  >
                    {chat.title}
                  </span>
                  {chat.isPinned ? (
                    <Pin className="size-3 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                  ) : null}
                </div>
              )}
              {hostLabel ? (
                <span className="block truncate text-2xs text-muted-foreground">{hostLabel}</span>
              ) : null}
            </div>

            {!renaming ? (
              <div className="flex shrink-0 items-center gap-1">
                {showTime ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'text-2xs tabular-nums group-hover/standalone-chat:hidden group-focus-within/standalone-chat:hidden',
                      menuOpen && 'hidden',
                      chat.isActive ? 'text-foreground/80' : 'text-muted-foreground'
                    )}
                  >
                    {timestamp}
                  </span>
                ) : null}
                <StandaloneChatStatusMark status={chat.status} unread={chat.unread} />
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
                  <span
                    className={cn(
                      'pointer-events-auto opacity-0 group-hover/standalone-chat:opacity-100 group-focus-within/standalone-chat:opacity-100',
                      menuOpen && 'opacity-100'
                    )}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost-on-accent"
                        size="icon-xs"
                        className="relative"
                        aria-label={t(
                          'sidebar.standaloneChats.rowActions',
                          'Chat actions: {{title}}',
                          {
                            title: chat.title
                          }
                        )}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Ellipsis className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                  </span>
                  <DropdownMenuContent
                    align="end"
                    className="w-44"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <StandaloneChatMenuItems
                      chat={chat}
                      kind="dropdown"
                      actions={actions}
                      onStartRename={() => setRenaming(true)}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : null}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <StandaloneChatMenuItems
          chat={chat}
          kind="context"
          actions={actions}
          onStartRename={() => setRenaming(true)}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
})
