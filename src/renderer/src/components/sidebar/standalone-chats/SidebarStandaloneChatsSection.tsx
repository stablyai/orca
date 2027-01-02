import React, { memo, useCallback, useState } from 'react'
import { ChevronRight, Loader2, Plus } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { STANDALONE_CHATS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { usePublishStandaloneChatShortcutTargets } from './standalone-chat-shortcuts'
import type { StandaloneSidebarChatsSummary } from './standalone-sidebar-chats'
import { StandaloneChatRow } from './StandaloneChatRow'
import { useStandaloneSidebarChats } from './use-standalone-sidebar-chats'

function StandaloneChatsCollapsedSummary({
  summary
}: {
  summary: StandaloneSidebarChatsSummary
}): React.JSX.Element | null {
  if (summary.total === 0) {
    return null
  }
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none ml-auto flex shrink-0 items-center gap-1.5 pr-1 text-2xs tabular-nums text-muted-foreground"
    >
      {summary.needsAttention > 0 ? (
        <AgentStateDot state="waiting" size="sm" title={null} />
      ) : summary.working > 0 ? (
        <AgentStateDot state="working" size="sm" title={null} />
      ) : summary.unread > 0 ? (
        <span className="size-1.5 rounded-full bg-unread" />
      ) : null}
      <span>{summary.total}</span>
    </span>
  )
}

const SidebarStandaloneChatsSectionBody = memo(function SidebarStandaloneChatsSectionBody({
  onOpenChat
}: {
  onOpenChat: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = React.useRef<HTMLDivElement>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const collapsed = useAppStoreKey('collapsedGroups', (groups) =>
    groups.has(STANDALONE_CHATS_GROUP_KEY)
  )
  const toggleCollapsed = useCallback(
    () => appStoreActions.toggleCollapsedGroup(STANDALONE_CHATS_GROUP_KEY),
    []
  )

  const { chats, archivedChats, summary, actions, spansMultipleHosts } = useStandaloneSidebarChats({
    collapsed,
    toggleCollapsed,
    onOpenChat,
    listRef
  })

  const isWebClient = isWebClientLocation()
  const newChatLabel = t('sidebar.standaloneChats.newChat', 'New chat')
  const collapseLabel = collapsed
    ? t('sidebar.standaloneChats.expand', 'Expand Chats')
    : t('sidebar.standaloneChats.collapse', 'Collapse Chats')
  const foldAriaLabel = t(
    'sidebar.standaloneChats.foldSummary',
    '{{action}}, {{total}} chats, {{attention}} need input, {{unread}} unread, {{working}} working',
    {
      action: collapseLabel,
      total: summary.total,
      attention: summary.needsAttention,
      unread: summary.unread,
      working: summary.working
    }
  )

  const hasArchived = archivedChats.length > 0
  const showArchivedList = hasArchived && archivedOpen
  usePublishStandaloneChatShortcutTargets({
    chats,
    archivedChats,
    collapsed,
    showArchivedList,
    openChat: actions.openChat
  })

  return (
    <section
      data-sidebar-standalone-chats-section=""
      aria-label={t('sidebar.standaloneChats.title', 'Chats')}
      className={cn(
        'flex shrink-0 flex-col border-b border-worktree-sidebar-section-divider pb-1.5',
        !collapsed && 'max-h-[32%]'
      )}
    >
      <SidebarSectionHeader
        title={t('sidebar.standaloneChats.title', 'Chats')}
        sectionId="standalone-chats"
        fold={{
          collapsed,
          label: foldAriaLabel,
          tooltip: collapseLabel,
          onToggle: toggleCollapsed
        }}
        summary={collapsed ? <StandaloneChatsCollapsedSummary summary={summary} /> : undefined}
        actions={
          !isWebClient ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={actions.creating}
                  aria-label={newChatLabel}
                  onClick={() => void actions.createChat()}
                >
                  {actions.creating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Plus className="size-3.5" strokeWidth={2.25} />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {newChatLabel}
              </TooltipContent>
            </Tooltip>
          ) : null
        }
      />

      {!collapsed ? (
        <div
          ref={listRef}
          data-standalone-chats-list=""
          className="worktree-sidebar-scrollbar flex min-h-0 flex-col gap-0.5 overflow-y-auto px-1"
        >
          {chats.length === 0 && !hasArchived ? (
            <div className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs text-muted-foreground">
              <span className="truncate">
                {t('sidebar.standaloneChats.empty', 'No standalone chats yet')}
              </span>
              {!isWebClient ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  disabled={actions.creating}
                  onClick={() => void actions.createChat()}
                >
                  {newChatLabel}
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {chats.map((chat) => (
                <StandaloneChatRow
                  key={chat.key}
                  chat={chat}
                  showHostContext={spansMultipleHosts}
                  actions={actions}
                />
              ))}
              {hasArchived ? (
                <div className="pt-1">
                  <button
                    type="button"
                    aria-expanded={showArchivedList}
                    onClick={() => setArchivedOpen((open) => !open)}
                    className="flex h-6 w-full items-center gap-1 rounded-md px-2 text-2xs font-medium text-muted-foreground transition-colors hover:bg-worktree-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
                  >
                    <ChevronRight
                      className={cn(
                        'size-3 shrink-0 transition-transform motion-reduce:transition-none',
                        showArchivedList && 'rotate-90'
                      )}
                      aria-hidden="true"
                    />
                    <span>{t('sidebar.standaloneChats.archived', 'Archived')}</span>
                    <span className="tabular-nums">{archivedChats.length}</span>
                  </button>
                  {showArchivedList ? (
                    <div className="mt-0.5 flex flex-col gap-0.5">
                      {archivedChats.map((chat) => (
                        <StandaloneChatRow
                          key={chat.key}
                          chat={chat}
                          showHostContext={spansMultipleHosts}
                          actions={actions}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  )
})

export function SidebarStandaloneChatsSection({
  visible,
  onOpenChat
}: {
  visible: boolean
  onOpenChat: () => void
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.standaloneChats"
      surface="sidebar"
      resetKey={visible}
      reportAsCrash={visible}
      fallback={visible ? undefined : () => null}
    >
      <SidebarStandaloneChatsSectionBody onOpenChat={onOpenChat} />
    </RecoverableRenderErrorBoundary>
  )
}
