import { openThreadMenu } from '@/components/sidebar/threads/unified/open-thread-menu'
import React, { useCallback } from 'react'
import { Ellipsis, ChevronDown, Send, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DashboardAgentChildDisclosure } from './DashboardAgentChildDisclosure'

type DashboardAgentRowTrailingControlsProps = {
  childAgentCount?: number
  childAgentsExpanded?: boolean
  onToggleChildAgents?: () => void
  paneKey: string
  relativeTimestamp: string | null
  expanded: boolean
  hideExpand: boolean
  /** Subagents have no dismissible store entry; hide the otherwise inert control. */
  hideDismiss?: boolean
  threadMenu?: boolean
  sendTargetStatus?: 'eligible' | 'disabled' | 'sending'
  onDismiss: (paneKey: string) => void
  onToggleExpanded: () => void
  onSendTargetClick?: (paneKey: string) => void
}

export function DashboardAgentRowTrailingControls({
  childAgentCount,
  childAgentsExpanded = false,
  onToggleChildAgents,
  paneKey,
  relativeTimestamp,
  expanded,
  hideExpand,
  hideDismiss = false,
  threadMenu = false,
  sendTargetStatus,
  onDismiss,
  onToggleExpanded,
  onSendTargetClick
}: DashboardAgentRowTrailingControlsProps): React.JSX.Element {
  const t = useTranslate()
  // Nested controls must not activate the agent row or enclosing worktree card.
  const stopMouseDown = useCallback((event: React.MouseEvent) => {
    event.stopPropagation()
  }, [])
  const stopKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }, [])
  const handleDismiss = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation()
      if (threadMenu) {
        openThreadMenu(event.currentTarget)
        return
      }
      onDismiss(paneKey)
    },
    [onDismiss, paneKey, threadMenu]
  )
  const handleToggleExpand = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      onToggleExpanded()
    },
    [onToggleExpanded]
  )
  const handleInlineSendTargetClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (sendTargetStatus === 'eligible') {
        onSendTargetClick?.(paneKey)
      }
    },
    [onSendTargetClick, paneKey, sendTargetStatus]
  )

  const DismissIcon = threadMenu ? Ellipsis : X
  const dismissLabel = threadMenu
    ? t('threads.actions', 'Thread actions')
    : t('auto.components.dashboard.DashboardAgentRow.b06e13fcf7', 'Dismiss agent')
  const dismissTitle = threadMenu
    ? t('threads.actions', 'Thread actions')
    : t('auto.components.dashboard.DashboardAgentRow.5ae84475cc', 'Dismiss')
  const hasChildDisclosure = Boolean(childAgentCount && onToggleChildAgents)
  const hasSendTargetButton = sendTargetStatus === 'eligible' || sendTargetStatus === 'sending'

  return (
    <span
      className={cn(
        // Reserve the disclosure height even when there are no children.
        'relative ml-auto flex h-5 shrink-0 items-center justify-end',
        hasChildDisclosure ? 'gap-1' : hasSendTargetButton ? 'min-w-12' : 'w-12'
      )}
    >
      {hasSendTargetButton && (
        <button
          type="button"
          onClick={handleInlineSendTargetClick}
          onMouseDown={stopMouseDown}
          onKeyDown={stopKeyDown}
          disabled={sendTargetStatus === 'sending'}
          className={cn(
            'worktree-agent-send-target-button z-10 inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium leading-none transition-[background-color,border-color,color,opacity] whitespace-nowrap',
            sendTargetStatus === 'sending' && 'cursor-progress opacity-75'
          )}
          aria-label={t(
            'auto.components.dashboard.DashboardAgentRow.0272969e28',
            'Send to this agent'
          )}
          title={t('auto.components.dashboard.DashboardAgentRow.0272969e28', 'Send to this agent')}
        >
          <Send className="size-3" />
          <span>{t('auto.components.dashboard.DashboardAgentRow.912e136cd9', 'Send')}</span>
        </button>
      )}
      {!hasChildDisclosure && !sendTargetStatus && hideDismiss && relativeTimestamp !== null && (
        <span
          className="pointer-events-none shrink-0 text-[10px] leading-none text-muted-foreground/60"
          aria-hidden
        >
          {relativeTimestamp}
        </span>
      )}
      {/* Timestamp and dismiss share a slot; always-visible dismiss controls on touch must hide the timestamp too. */}
      {!hasChildDisclosure && !sendTargetStatus && !hideDismiss && relativeTimestamp !== null && (
        <span className="relative grid grid-cols-1 grid-rows-1 shrink-0 items-center justify-items-end">
          <span
            className={cn(
              '[grid-area:1/1] pointer-events-none text-[10px] leading-none text-muted-foreground/60',
              'transition-opacity duration-150',
              'group-hover/agent-row:opacity-0 [@media(hover:none)]:opacity-0'
            )}
            aria-hidden
          >
            {relativeTimestamp}
          </span>
          <button
            type="button"
            onClick={handleDismiss}
            onMouseDown={stopMouseDown}
            onKeyDown={stopKeyDown}
            className={cn(
              '[grid-area:1/1] inline-flex items-center justify-center text-muted-foreground/70 hover:text-foreground',
              'can-hover:opacity-0 transition-opacity duration-150',
              'group-hover/agent-row:opacity-100 focus-visible:opacity-100'
            )}
            aria-haspopup={threadMenu ? 'menu' : undefined}
            aria-label={dismissLabel}
            title={dismissTitle}
          >
            <DismissIcon className="size-3.5" />
          </button>
        </span>
      )}
      {!sendTargetStatus && !hideDismiss && (hasChildDisclosure || relativeTimestamp === null) && (
        <button
          type="button"
          onClick={handleDismiss}
          onMouseDown={stopMouseDown}
          onKeyDown={stopKeyDown}
          className={cn(
            'inline-flex shrink-0 items-center justify-center text-muted-foreground/70 hover:text-foreground',
            'can-hover:opacity-0 transition-opacity duration-150',
            'group-hover/agent-row:opacity-100 focus-visible:opacity-100'
          )}
          aria-haspopup={threadMenu ? 'menu' : undefined}
          aria-label={dismissLabel}
          title={dismissTitle}
        >
          <DismissIcon className="size-3.5" />
        </button>
      )}
      {hasChildDisclosure && (
        <DashboardAgentChildDisclosure
          childAgentCount={childAgentCount}
          childAgentsExpanded={childAgentsExpanded}
          onToggleChildAgents={onToggleChildAgents}
          timestamp={
            <span className="text-[10px] leading-none text-muted-foreground/60">
              {relativeTimestamp}
            </span>
          }
        />
      )}
      {!hideExpand && (
        <button
          type="button"
          onClick={handleToggleExpand}
          onMouseDown={stopMouseDown}
          onKeyDown={stopKeyDown}
          className="inline-flex shrink-0 items-center justify-center text-muted-foreground/60 hover:text-foreground"
          aria-label={
            expanded
              ? t('auto.components.dashboard.DashboardAgentRow.a41fb5376e', 'Collapse details')
              : t('auto.components.dashboard.DashboardAgentRow.a743da52ff', 'Expand details')
          }
          aria-expanded={expanded}
        >
          <ChevronDown
            className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-180')}
          />
        </button>
      )}
    </span>
  )
}
