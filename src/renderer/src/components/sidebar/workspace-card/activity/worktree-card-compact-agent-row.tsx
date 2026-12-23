import React, { useCallback, useState } from 'react'
import { X } from 'lucide-react'
import { DashboardAgentChildDisclosure } from '@/components/dashboard/rows/DashboardAgentChildDisclosure'
import { AGENT_ROW_TITLE_BESIDE_MODEL_CHIP } from '@/components/dashboard/rows/agent-row-title-floor'
import {
  AgentStateDot,
  agentStateLabel,
  type AgentDotState
} from '@/components/agent/status/AgentStateDot'
import { AgentChildRowContent } from '@/components/agent/status/AgentChildRowContent'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/components/dashboard/rows/dashboard-agent-row'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { cn } from '@/lib/class-names'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { useClaudeAgentRowView } from '@/components/dashboard/rows/use-claude-agent-row-view'
import { useAgentSendTargetRow } from '@/components/dashboard/rows/use-agent-send-target-row'
import './worktree-card-agent-summary'
import { agentRowDisplayDotState as getAgentDotState } from '../../../../../../shared/agent-row-dot-state'
import { getAgentRowPrimaryText } from '../../../../../../shared/agent-status/presentation/agent-row-primary-text'
import { useAgentRowConversationNaming } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { forkMarkedNameText } from '@/components/native-chat/fork/fork-marked-name-text'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import CacheTimer, { usePromptCacheCountdownForPane } from './CacheTimer'
import { agentNoUpdateText } from '@/components/agent/status/agent-no-update-text'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { translate } from '@/i18n/i18n'
import { compactAgentStatusLine } from '../../../../../../shared/agent-status/presentation/agent-compact-status'
import { getCompactAgentLineOrder } from './worktree-card-compact-agent-line-order'
import type { ProgramStatusPresentation } from '../../../../../../shared/program-status/presentation'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useAgentRowMenuTrigger } from '../../workspace-actions/context-menu/agent-row-menu-target'
import { useAppStore } from '@/store'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { isDismissibleFinishedAgentRow } from './worktree-agent-row-dismissal'

function getCompactAgentPrimary(
  agent: DashboardAgentRowData,
  conversationName: string | null
): string {
  const prompt = conversationName ?? getAgentRowPrimaryText(agent.entry)
  return prompt || agentStateLabel(getAgentDotState(agent))
}

/** What the agent itself reported, or null when it has said nothing yet. */
export function getCompactAgentStatus(
  agent: DashboardAgentRowData,
  now: number,
  lastAssistantMessageOverride?: string,
  presentation: ProgramStatusPresentation = resolveRowProgramStatus(agent).presentation,
  t?: Translate
): string | null {
  const tr = t ?? translate
  return compactAgentStatusLine({
    entry: agent.entry,
    state: agent.state,
    presentation,
    now,
    labels: {
      stopping: tr('components.native-chat.status.stopping', 'Stopping…'),
      monitoring: agentStateLabel('monitoring', tr),
      noUpdate: (entry, at) => agentNoUpdateText(entry, at, tr)
    },
    ...(lastAssistantMessageOverride !== undefined
      ? { lastAssistantMessage: lastAssistantMessageOverride }
      : {})
  })
}

export function getCompactAgentSecondary(
  agent: DashboardAgentRowData,
  now: number,
  lastAssistantMessageOverride?: string,
  presentation: ProgramStatusPresentation = resolveRowProgramStatus(agent).presentation,
  t?: Translate
): string {
  const status = getCompactAgentStatus(agent, now, lastAssistantMessageOverride, presentation, t)
  if (status) {
    return status
  }
  // Why: child rows without descriptions use their role as primary text; repeating its formatted label adds no information.
  if (agent.rowSource === 'subagent' && agent.entry.prompt?.trim() === agent.agentType.trim()) {
    return ''
  }
  return formatAgentTypeLabel(agent.agentType)
}

/** When the row's short age counts from: when it finished, else when it started. */
export function getCompactAgentTimestamp(agent: DashboardAgentRowData): number | null {
  const doneAt = lastEnteredDoneAt(agent)
  if (doneAt !== null) {
    return doneAt
  }
  const startedAt = agent.startedAt > 0 ? agent.startedAt : agent.entry.stateStartedAt
  return startedAt > 0 ? startedAt : null
}

function getCompactAgentTime(
  agent: DashboardAgentRowData,
  now: number,
  intlLocale: string
): string | null {
  const at = getCompactAgentTimestamp(agent)
  return at === null ? null : formatUiShortTimeAgo(at, intlLocale, now)
}

type CompactAgentRowProps = {
  showModel?: boolean
  agent: DashboardAgentRowData
  now: number
  parentConversationDescription?: string
  onActivate: (tabId: string, paneKey: string) => void
  // Send-target mode temporarily turns compact rows into the picker, matching full agent rows.
  sendTargetStatus?: 'eligible' | 'disabled' | 'sending'
  sendTargetDisabledReason?: string
  onSendTargetClick?: (paneKey: string) => void
  childAgentCount?: number
  childAgentsExpanded?: boolean
  // Shown beside the collapsed count so hidden sub-agent work stays visible.
  collapsedChildAgentsState?: AgentDotState
  onToggleChildAgents?: () => void
  isFocusedPane?: boolean
  hideIdentityIcon?: boolean
  cacheTimerActive?: boolean
  isUnvisited?: boolean
  /** Finished rows offer an X in the timestamp slot. */
  onDismiss?: (paneKey: string) => void
}

export const CompactAgentRow = React.memo(function CompactAgentRow({
  agent,
  showModel = true,
  now,
  parentConversationDescription,
  onActivate,
  sendTargetStatus,
  sendTargetDisabledReason,
  onSendTargetClick,
  childAgentCount,
  childAgentsExpanded = false,
  collapsedChildAgentsState,
  onToggleChildAgents,
  isFocusedPane = false,
  hideIdentityIcon = false,
  cacheTimerActive = true,
  isUnvisited = false,
  onDismiss
}: CompactAgentRowProps) {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const view = useClaudeAgentRowView(agent)
  const highlighted = view ? view.current && view.focused : isFocusedPane
  const hasChildDisclosure =
    typeof childAgentCount === 'number' &&
    childAgentCount > 0 &&
    typeof onToggleChildAgents === 'function'
  // Child agentType contains its name, not a provider; nesting conveys identity without a misleading letter icon.
  const hideIcon = hideIdentityIcon || agent.rowSource === 'subagent'
  const { presentation, dotStateOverride } = resolveRowProgramStatus(agent)
  const dotState = dotStateOverride ?? getAgentDotState(agent)
  const { name: conversationName, forked } = useAgentRowConversationNaming(agent)
  const primary = getCompactAgentPrimary(agent, conversationName)
  const forkNamed = forked && conversationName !== null
  const isLineageChild = agent.lineage?.depth === 1
  // Hold assistant text per positive turn clock; derive during render so a discarded render cannot cache a message
  // and the hold is never one commit behind the message it replaces.
  const turn = agent.entry.stateStartedAt
  const currentMessage = agent.entry.lastAssistantMessage?.trim() ?? ''
  const turnHoldable = agent.state === 'working' && turn > 0
  const [held, setHeld] = useState<{ turn: number; message: string } | null>(null)
  if (turnHoldable && currentMessage) {
    if (held?.turn !== turn || held.message !== currentMessage) {
      setHeld({ turn, message: currentMessage })
    }
  } else if (!turnHoldable && held !== null) {
    setHeld(null)
  }
  const stableMessage =
    turnHoldable && !currentMessage && held?.turn === turn ? held.message : undefined
  const secondary = getCompactAgentSecondary(agent, now, stableMessage, presentation, t)
  const { leadingText, trailingText } = getCompactAgentLineOrder(agent, primary, secondary, t)
  const shownText = (text: string): string =>
    forkNamed && text === primary ? forkMarkedNameText(t, text) : text
  const shownNode = (text: string): React.ReactNode =>
    forkNamed && text === primary ? <ForkMarkedName name={text} /> : text
  const rowTitle = `${shownText(leadingText)}${trailingText ? ` - ${shownText(trailingText)}` : ''}`
  const model = agent.entry.model?.trim() ?? ''
  const shortTime = getCompactAgentTime(agent, now, intlLocale)
  const cacheTimer = usePromptCacheCountdownForPane(agent.paneKey, cacheTimerActive)

  const handleActivate = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation()
      // Child agents activate their spawning parent pane because they have no pane of their own.
      onActivate(agent.tab.id, agent.activationPaneKey ?? agent.paneKey)
      void viewClaudeAgentFromRow(agent)
    },
    [agent, onActivate]
  )
  const menuTrigger = useAgentRowMenuTrigger(agent, handleActivate, sendTargetStatus)
  const sendTargetRow = useAgentSendTargetRow(agent.paneKey, sendTargetStatus, onSendTargetClick)
  const hasLivePty = useAppStore((s) => tabHasLivePty(s.ptyIdsByTabId, agent.tab.id))
  const dismissible =
    onDismiss !== undefined &&
    !sendTargetStatus &&
    !hasChildDisclosure &&
    isDismissibleFinishedAgentRow(agent, hasLivePty)
  const handleDismiss = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onDismiss?.(agent.paneKey)
    },
    [agent.paneKey, onDismiss]
  )
  const timestampText = shortTime ? (
    <span
      className={cn(
        'min-w-6 shrink-0 text-right text-3xs tabular-nums',
        highlighted ? 'text-foreground/80' : 'text-muted-foreground/85',
        dismissible &&
          '[grid-area:1/1] transition-opacity duration-150 group-hover/compact-agent-row:opacity-0 group-focus-within/compact-agent-row:opacity-0 [@media(hover:none)]:opacity-0'
      )}
    >
      {shortTime}
    </span>
  ) : null
  // Timestamp and dismiss share a slot, as on full agent rows.
  const timestamp = dismissible ? (
    <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
      {timestampText}
      <button
        type="button"
        onClick={handleDismiss}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.stopPropagation()
          }
        }}
        className={cn(
          '[grid-area:1/1] inline-flex items-center justify-center text-muted-foreground/70 hover:text-foreground',
          'can-hover:opacity-0 transition-opacity duration-150',
          'group-hover/compact-agent-row:opacity-100 focus-visible:opacity-100'
        )}
        aria-label={t('auto.components.dashboard.DashboardAgentRow.b06e13fcf7', 'Dismiss agent')}
        title={t('auto.components.dashboard.DashboardAgentRow.5ae84475cc', 'Dismiss')}
      >
        <X className="size-3" />
      </button>
    </span>
  ) : (
    timestampText
  )

  // Focused fills wash out muted text; brighten the lead while preserving unread emphasis.
  const leadClassName = cn(
    isUnvisited ? 'font-semibold text-foreground' : 'font-normal text-foreground/80',
    highlighted && !isUnvisited && 'text-foreground'
  )

  const modelChip =
    showModel && model ? (
      <span
        className={cn(
          'min-w-0 max-w-24 truncate font-mono text-3xs',
          highlighted ? 'text-foreground/80' : 'text-muted-foreground'
        )}
        title={model}
      >
        {model}
      </span>
    ) : null
  const line = (
    <span
      className={cn('min-w-0 flex-1 truncate', modelChip && AGENT_ROW_TITLE_BESIDE_MODEL_CHIP)}
      title={sendTargetDisabledReason ? undefined : rowTitle}
    >
      <span className={leadClassName}>{shownNode(leadingText)}</span>
      {trailingText && (
        <span className={highlighted ? 'text-foreground/80' : 'text-muted-foreground'}>
          {' '}
          - {shownNode(trailingText)}
        </span>
      )}
    </span>
  )

  // Per-row extras sit left of the model chip so the chip and timestamp stay aligned columns.
  const rowBadges = (
    <>
      {hasChildDisclosure && !childAgentsExpanded && (
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-0.5 text-3xs tabular-nums',
            highlighted ? 'text-foreground/80' : 'text-muted-foreground'
          )}
        >
          {collapsedChildAgentsState && (
            <AgentStateDot state={collapsedChildAgentsState} size="sm" tooltipSide="right" />
          )}
          +{childAgentCount}
        </span>
      )}
      {cacheTimer && <CacheTimer startedAt={cacheTimer.startedAt} ttlMs={cacheTimer.ttlMs} />}
    </>
  )

  const rowBody = (
    <>
      {agent.childRow ? (
        <>
          {/* Share chat-strip child content so both surfaces report the same state. */}
          <AgentChildRowContent
            row={agent.childRow}
            now={now}
            leadClassName={leadClassName}
            trailClassName={highlighted ? 'text-foreground/80' : 'text-muted-foreground'}
            separator=" - "
            dotTitle={sendTargetDisabledReason ? null : undefined}
            tooltipSide="right"
            lineTitle={!sendTargetDisabledReason}
            lineClassName={modelChip ? AGENT_ROW_TITLE_BESIDE_MODEL_CHIP : undefined}
          />
          {rowBadges}
          {modelChip}
        </>
      ) : (
        <>
          {/* Show the actionable disabled reason over every hit area. */}
          <AgentStateDot
            state={dotState}
            size="sm"
            title={sendTargetDisabledReason ? null : undefined}
            tooltipSide="right"
            progress={presentation.progress}
            unread={isUnvisited}
          />
          {!hideIcon && (
            <span className="inline-flex shrink-0" title={formatAgentTypeLabel(agent.agentType)}>
              <AgentTypeIcon agentType={agent.agentType} size={13} />
            </span>
          )}
          {modelChip ? (
            <span className="flex min-w-0 flex-1 items-center gap-1">
              {line}
              {rowBadges}
              {modelChip}
            </span>
          ) : (
            <>
              {line}
              {rowBadges}
            </>
          )}
        </>
      )}
      {hasChildDisclosure ? (
        <DashboardAgentChildDisclosure
          childAgentCount={childAgentCount}
          childAgentsExpanded={childAgentsExpanded}
          onToggleChildAgents={onToggleChildAgents}
          timestamp={timestamp}
        />
      ) : (
        timestamp
      )}
    </>
  )

  return (
    <div
      draggable={false}
      className={cn(
        'compact-agent-row agent-disclosure-row group/compact-agent-row min-w-0 cursor-pointer rounded-sm px-1 text-[11px] leading-none',
        'text-muted-foreground worktree-agent-row-hover',
        hasChildDisclosure && 'worktree-agent-lineage-parent-row',
        isLineageChild && 'worktree-agent-lineage-child-row',
        'flex h-6 items-center gap-1',
        highlighted && 'bg-worktree-sidebar-accent',
        sendTargetStatus === 'sending' && 'cursor-progress opacity-75',
        sendTargetStatus === 'disabled' && 'cursor-default opacity-60'
      )}
      onClickCapture={sendTargetRow.onClickCapture}
      onClick={handleActivate}
      onMouseDown={(e) => {
        e.stopPropagation()
        sendTargetRow.onMouseDown(e)
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDragStart={(e) => e.stopPropagation()}
      data-workspace-agent-row=""
      {...menuTrigger}
      data-agent-pane-key={agent.paneKey}
      data-focused-agent-pane={highlighted ? 'true' : undefined}
      data-current={view?.current ? 'true' : undefined}
      aria-current={view?.current ? 'true' : undefined}
      aria-description={parentConversationDescription}
      data-agent-send-target={sendTargetStatus}
      role={agent.lineage ? 'treeitem' : undefined}
      aria-level={agent.lineage ? agent.lineage.depth + 1 : undefined}
      aria-expanded={hasChildDisclosure ? childAgentsExpanded : undefined}
      title={sendTargetDisabledReason}
    >
      {rowBody}
    </div>
  )
})
