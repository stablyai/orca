import React, { useCallback } from 'react'
import { Check, ChevronDown, Send, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { RowDismissKind } from '@/components/sidebar/threads/unified/use-row-archive'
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
  dismissAs: RowDismissKind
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
  dismissAs,
  sendTargetStatus,
  onDismiss,
  onToggleExpanded,
  onSendTargetClick
}: DashboardAgentRowTrailingControlsProps): React.JSX.Element {
  const t = useTranslate()
  const hideDismiss = dismissAs === 'none'
  const running = dismissAs === 'running'
  const archives = running || dismissAs === 'archive'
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
      if (!running && event.detail <= 1) {
        onDismiss(paneKey)
      }
    },
    [onDismiss, paneKey, running]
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

  const DismissIcon = archives ? Check : X
  const dismissLabel = archives
    ? t('threads.markDone', 'Mark as done')
    : t('components.dashboard.agentRow.closeAgent', 'Close agent')
  const dismissTitle = running
    ? t('threads.archiveRunning', 'This thread is running. Stop it or answer it first.')
    : archives
      ? dismissLabel
      : t('components.dashboard.agentRow.close', 'Close')
  const hasChildDisclosure = Boolean(childAgentCount && onToggleChildAgents)
  const hasSendTargetButton = sendTargetStatus === 'eligible' || sendTargetStatus === 'sending'

  return (
    <span
      className={cn(
        // Reserve the disclosure height even when there are no children.
        'relative ml-auto flex h-5 shrink-0 items-center justify-end',
        hasChildDisclosure ? 'gap-1' : hasSendTargetButton ? 'min-w-12' : 'max-w-16 min-w-12'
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
      {!sendTargetStatus && !hideDismiss && (
        <span className="group/dismiss relative grid shrink-0 items-center justify-items-end">
          {!hasChildDisclosure && relativeTimestamp !== null && (
            <span
              className={cn(
                '[grid-area:1/1] pointer-events-none text-[10px] leading-none text-muted-foreground/60',
                'transition-opacity duration-150',
                'group-hover/agent-row:opacity-0 group-has-focus-visible/dismiss:opacity-0 [@media(hover:none)]:opacity-0'
              )}
              aria-hidden
            >
              {relativeTimestamp}
            </span>
          )}
          <button
            type="button"
            onClick={handleDismiss}
            onMouseDown={stopMouseDown}
            onKeyDown={stopKeyDown}
            className={cn(
              '[grid-area:1/1] inline-flex items-center justify-center text-muted-foreground/70',
              running ? 'cursor-not-allowed' : 'hover:text-foreground',
              'can-hover:opacity-0 transition-opacity duration-150',
              'group-hover/agent-row:opacity-100 focus-visible:opacity-100'
            )}
            aria-label={dismissLabel}
            aria-disabled={running || undefined}
            title={dismissTitle}
          >
            <DismissIcon className={cn('size-3.5', running && 'opacity-50')} />
          </button>
        </span>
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
