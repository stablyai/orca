import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'
import React, { useState, useCallback } from 'react'
import { cn } from '@/lib/class-names'
import {
  opensClaudeParentConversation,
  viewClaudeAgentFromRow
} from '@/lib/agent-session/navigation/claude-agent-row-view'
import { useClaudeAgentRowView } from './rows/use-claude-agent-row-view'
import { useAgentSendTargetRow } from './rows/use-agent-send-target-row'
import {
  AgentStateDot,
  agentStateProgressLabel,
  type AgentDotState
} from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DashboardAgentRowMessage } from './rows/DashboardAgentRowMessage'
import { DashboardAgentRowTrailingControls } from './rows/DashboardAgentRowTrailingControls'
import { DashboardAgentRowToolStep } from './rows/DashboardAgentRowToolStep'
import {
  AGENT_ROW_TITLE_BESIDE_ELSEWHERE,
  AGENT_ROW_TITLE_BESIDE_MODEL_CHIP
} from './rows/agent-row-title-floor'
import { userAttentionLine } from '#shared/program-status/user-attention'
import { programStatusAttentionLine } from '../../../../shared/program-status/presentation'
import {
  agentRowToolInput,
  showsAgentToolPreview
} from '../../../../shared/agent-status/presentation/agent-row-tool-preview'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { agentRowStoppingLabel } from '@/lib/agent-status/presentation/agent-row-stopping-label'
import {
  agentRowDisplayDotState,
  agentRowDotState as asDotState
} from '../../../../shared/agent-row-dot-state'
import {
  agentMainAgentVerdict,
  agentVerdictDisplayMark
} from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { agentToolDisplayName } from '../../../../shared/agent-status/presentation/agent-tool-preview'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { getAgentRowPrimaryText } from '../../../../shared/agent-status/presentation/agent-row-primary-text'
import { useAgentRowConversationName } from './rows/use-agent-row-conversation-name'
import { agentRowTimeAt, lastEnteredDoneAt } from './rows/agent-finished-timestamp'
import { agentChildRowMessageLine } from '@/lib/agent-status/presentation/agent-child-row-text'
import { agentNoUpdateText } from '@/lib/agent-status/presentation/agent-no-update-text'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { RowDismissKind } from '@/components/sidebar/threads/unified/use-row-archive'
import { AgentElsewhereLabel } from '@/components/sidebar/AgentElsewhereLabel'
import { rowHasRoomForElsewhere } from '@/components/sidebar/use-agent-elsewhere-label'
import { useAgentRowMenuTrigger } from '@/components/sidebar/workspace-actions/context-menu/agent-row-menu-target'

// Detached roots can keep the same translator across resource revisions.
function timeAgoLocale(
  times: readonly (number | null)[],
  now: number,
  _t: Translate,
  _revision: number
): string | null {
  return times.some((at) => at !== null && now - at >= 60_000)
    ? getIntlLocaleForCopy('auto.components.dashboard.DashboardAgentRow.timeAgo')
    : null
}

function formatTimeAgo(ts: number, now: number, t: Translate, locale: string | null): string {
  if (locale === null || now - ts < 60_000) {
    return t('auto.components.dashboard.DashboardAgentRow.justNow', 'just now')
  }
  return t('auto.components.dashboard.DashboardAgentRow.timeAgo', '{{duration}} ago', {
    duration: formatUiShortTimeAgo(ts, locale, now)
  })
}

// A child row's silence is the model's, on the clock its compact row and the strip read.
function rowNoUpdateLabel(agent: DashboardAgentRowData, now: number, t: Translate): string {
  return agentNoUpdateText(
    agent.childRow ? { updatedAt: agent.childRow.recencyAt } : agent.entry,
    now,
    t
  )
}

function stateDotTooltipLabel(
  agent: DashboardAgentRowData,
  dotState: AgentDotState,
  t: Translate
): string {
  if (dotState === 'interrupted') {
    // Shared agentVerdictStatusLine's choice, translated: only a user Stop has its own wording.
    return agentVerdictDisplayMark(agent.entry) === 'interrupted' &&
      agentMainAgentVerdict(agent.entry) === 'cancellation'
      ? t('auto.components.dashboard.DashboardAgentRowMessage.1ec01cef03', 'Interrupted by user')
      : agentStateLabel(dotState, t)
  }
  return agentStateLabel(dotState, t)
}

type Props = {
  showModel?: boolean
  agent: DashboardAgentRowData
  executionHostId?: ExecutionHostId
  onDismiss: (paneKey: string) => void
  /** The Unified sidebar uses Mark as done for recorded threads. */
  dismissAs?: RowDismissKind
  /** Navigate to this agent's tab; paneKey lets the caller mark-visit the exact clicked row. */
  onActivate: (tabId: string, paneKey: string) => void
  /** Why: injected from a parent so one shared tick re-renders every row's "Xm ago" (see hooks/use-now.ts), not a per-row interval. */
  now: number
  /** Why: bold prompt rides on the card's unvisited signal (shared with the workspace name), not per-agent state. */
  isUnvisited?: boolean
  elsewhereLabel?: string | null
  /** Why: inline variant passes 'sm' so the dot isn't mistaken for the adjacent ~12px agent icon. */
  stateDotSize?: 'sm' | 'md'
  /** Why: inline-in-card variant drops the redundant chevron and identity glyph in its tighter layout. */
  hideIdentityIcon?: boolean
  hideExpand?: boolean
  /** Reuse the row's hover tint to show the focused terminal pane's agent. */
  isFocusedPane?: boolean
  // Why: inline-card orchestration rows can fold their child agents.
  childAgentCount?: number
  childAgentsExpanded?: boolean
  // Shown beside the collapsed count so hidden child work stays visible.
  collapsedChildAgentsState?: AgentDotState
  onToggleChildAgents?: () => void
  // Why: chevron indentation replaces fixed-offset lineage connector art.
  hideLineageConnectors?: boolean
  // Why: send-popover target mode makes row clicks send/no-op instead of navigating.
  sendTargetStatus?: 'eligible' | 'disabled' | 'sending'
  sendTargetDisabledReason?: string
  onSendTargetClick?: (paneKey: string) => void
}

const DashboardAgentRow = React.memo(function DashboardAgentRow({
  agent,
  executionHostId,
  showModel = true,
  onDismiss,
  dismissAs = 'dismiss',
  onActivate,
  now,
  isUnvisited = false,
  elsewhereLabel,
  stateDotSize = 'md',
  hideIdentityIcon = false,
  hideExpand = false,
  isFocusedPane = false,
  childAgentCount,
  childAgentsExpanded = false,
  collapsedChildAgentsState,
  onToggleChildAgents,
  hideLineageConnectors = false,
  sendTargetStatus,
  sendTargetDisabledReason,
  onSendTargetClick
}: Props) {
  const t = useTranslate()
  const revision = useUiLanguageRevision()
  const { revision: agentsRevision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const view = useClaudeAgentRowView(agent)
  const highlighted = view ? view.current && view.focused : isFocusedPane
  const hasChildDisclosure =
    typeof childAgentCount === 'number' &&
    childAgentCount > 0 &&
    typeof onToggleChildAgents === 'function'
  const [expanded, setExpanded] = useState(false)
  const handleToggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev)
  }, [])
  // Why: stop propagation so the surrounding card's click handler can't override our tab activation.
  const handleActivate = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation()
      onActivate(agent.tab.id, agent.activationPaneKey ?? agent.paneKey)
      void viewClaudeAgentFromRow(agent)
    },
    [onActivate, agent]
  )
  const menuTrigger = useAgentRowMenuTrigger(agent, handleActivate, sendTargetStatus)
  const sendTargetRow = useAgentSendTargetRow(agent.paneKey, sendTargetStatus, onSendTargetClick)
  const startedAt = agent.startedAt > 0 ? agent.startedAt : null
  const doneAt = lastEnteredDoneAt(agent)
  // Why: a row known only by its terminal title has no real clock.
  const rowAt = startedAt === null && doneAt === null ? null : agentRowTimeAt(agent)
  const conversationName = useAgentRowConversationName(agent)
  const prompt = conversationName ?? getAgentRowPrimaryText(agent.entry)
  // Why: prompt is '' when unknown, so fall back to the state label to keep the row labeled.
  const displayLabel =
    prompt ||
    agentStateLabel(
      agent.childRow?.displayState ?? asDotState(agent.state, agent.entry.workingMode),
      t
    )
  const model = agent.entry.model?.trim() ?? ''
  const isMonitoring = agent.state === 'working' && agent.entry.workingMode === 'monitoring'
  const isWorking = agent.state === 'working' && !isMonitoring
  // Show tool details only for working/approval waits; ended or monitoring turns have stale last-tool metadata.
  const stoppingLabel = agentRowStoppingLabel(agent.entry, agent.state, t)
  const showsTool = showsAgentToolPreview(agent.state) && !isMonitoring && stoppingLabel === null
  const { presentation, dotStateOverride } = resolveRowProgramStatus(agent)
  const toolName = showsTool ? agentToolDisplayName(agent.entry.toolName) : ''
  // Why the fallback: a hook-owned row without a tool line still shows what the program says it does.
  const toolInput = showsTool
    ? agentRowToolInput(agent.entry, agent.state) || presentation.message || ''
    : ''
  // Why: a child row's message line is the model's, so a child that ended without an outcome says so.
  const lastAssistantMessage = agent.childRow
    ? agentChildRowMessageLine(agent.childRow, t)
    : agentShownMessage(agent.entry.lastAssistantMessage).trim()
  const isInterrupted = agentVerdictDisplayMark(agent.entry) === 'interrupted'
  const lineage = agent.lineage
  const isLineageChild = lineage?.depth === 1
  const lineageChildCount = lineage?.childCount ?? 0
  const participatesInLineage = isLineageChild || lineageChildCount > 0
  const agentLabel = recomputeOn([agentsRevision, statuses], () =>
    getAgentLabel(agent.agentType, executionHostId, statuses)
  )
  const identityTitle =
    lineageChildCount > 0
      ? t(
          'auto.components.dashboard.DashboardAgentRow.dispatchedAgents',
          '{{agentType}} - dispatched {{count}} agents',
          {
            agentType: agentLabel,
            count: lineageChildCount,
            defaultValue_one: '{{agentType}} - dispatched {{count}} agent'
          }
        )
      : [agentLabel, model].filter(Boolean).join(' · ')
  // Surface failed main-agent outcomes even while subagents continue running.
  const dotState: AgentDotState = dotStateOverride ?? agentRowDisplayDotState(agent)
  const elsewhere = rowHasRoomForElsewhere(dotState, stoppingLabel, presentation)
    ? elsewhereLabel
    : null
  const noUpdateLabel = dotState === 'unverifiable' ? rowNoUpdateLabel(agent, now, t) : null
  const dotStatusLabel = agentStateProgressLabel(
    dotState,
    presentation.progress,
    noUpdateLabel ?? stateDotTooltipLabel(agent, dotState, t)
  )
  const dotTooltipLabel =
    isUnvisited && dotState === 'done'
      ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status: dotStatusLabel })
      : dotStatusLabel
  const locale = timeAgoLocale([startedAt, doneAt, rowAt], now, t, revision)
  const startedTimeAgo = startedAt !== null ? formatTimeAgo(startedAt, now, t, locale) : null
  const doneTimeAgo = doneAt !== null ? formatTimeAgo(doneAt, now, t, locale) : null
  const relativeTimestamp =
    noUpdateLabel ?? (rowAt !== null ? formatTimeAgo(rowAt, now, t, locale) : null)
  // The shown age leads the tooltip when neither line below explains it.
  const shownApart = relativeTimestamp !== startedTimeAgo && relativeTimestamp !== doneTimeAgo
  const tsParts: string[] = relativeTimestamp && shownApart ? [relativeTimestamp] : []
  if (startedTimeAgo !== null) {
    tsParts.push(
      t('auto.components.dashboard.DashboardAgentRow.startedAgo', 'started {{time}}', {
        time: startedTimeAgo
      })
    )
  }
  if (doneTimeAgo !== null) {
    tsParts.push(
      t('auto.components.dashboard.DashboardAgentRow.doneAgo', 'done {{time}}', {
        time: doneTimeAgo
      })
    )
  }

  const titleParts = sendTargetDisabledReason ? [sendTargetDisabledReason, ...tsParts] : tsParts

  // Why: interpolate-size:allow-keywords is the only way to animate height to/from auto without measuring in JS; falls back to an instant swap where unsupported.
  const label = (
    <span
      className={cn(
        'block min-w-0 flex-1 overflow-hidden text-[11px] leading-snug',
        elsewhere
          ? AGENT_ROW_TITLE_BESIDE_ELSEWHERE
          : showModel && model && AGENT_ROW_TITLE_BESIDE_MODEL_CHIP,
        'transition-[height] duration-200 ease-out [interpolate-size:allow-keywords]',
        expanded ? 'h-auto whitespace-pre-wrap break-words' : 'h-[1lh] truncate',
        isUnvisited ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground',
        // Why: the selected-row fill washes out muted text — keep it readable.
        highlighted && !isUnvisited && 'text-foreground/90'
      )}
      title={displayLabel}
    >
      {displayLabel}
    </span>
  )
  // Why: "+N" shows the hidden child count when collapsed; it sits left of the model chip so the chip column stays aligned.
  const childCountBadge = hasChildDisclosure && !childAgentsExpanded && (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-3xs font-normal leading-none text-muted-foreground/70 tabular-nums">
      {collapsedChildAgentsState && (
        <AgentStateDot state={collapsedChildAgentsState} size="sm" tooltipSide="right" />
      )}
      <span aria-hidden>+{childAgentCount}</span>
    </span>
  )

  return (
    // Why: no role="button" — nested interactive children (buttons, tooltip triggers) would violate ARIA nesting rules.
    <div
      onClickCapture={sendTargetRow.onClickCapture}
      onMouseDown={sendTargetRow.onMouseDown}
      onClick={handleActivate}
      className={cn(
        // Why: named group scopes the X-reveal to this row, not every row in the card.
        'agent-disclosure-row group/agent-row relative -ml-2 flex flex-col py-1',
        isLineageChild ? 'pl-5 pr-2' : 'px-2',
        // Why: hover wash stays softer than the enclosing card's highlight.
        'cursor-pointer rounded-sm worktree-agent-row-hover',
        hasChildDisclosure && 'worktree-agent-lineage-parent-row',
        isLineageChild && 'worktree-agent-lineage-child-row',
        sendTargetStatus === 'sending' && 'cursor-progress opacity-75',
        sendTargetStatus === 'disabled' && 'cursor-default opacity-60'
      )}
      data-workspace-agent-row=""
      {...menuTrigger}
      data-focused-agent-pane={highlighted ? 'true' : undefined}
      data-current={view?.current ? 'true' : undefined}
      aria-current={view?.current ? 'true' : undefined}
      aria-description={
        opensClaudeParentConversation(agent)
          ? t('auto.lib.claudeAgentRowView.openParentConversation', 'Open parent conversation')
          : undefined
      }
      data-agent-send-target={sendTargetStatus}
      title={titleParts.length > 0 ? titleParts.join(' • ') : undefined}
      role={participatesInLineage ? 'treeitem' : undefined}
      aria-level={participatesInLineage ? (lineage?.depth ?? 0) + 1 : undefined}
    >
      {lineageChildCount > 0 && !hideLineageConnectors ? (
        <span
          aria-hidden
          data-agent-lineage-parent-connector
          className="pointer-events-none absolute bottom-[-0.75rem] left-[13px] top-[1.05rem] border-l-[1.5px] border-muted-foreground/45 dark:border-muted-foreground/35"
        />
      ) : null}
      {isLineageChild && !hideLineageConnectors ? (
        <span
          aria-hidden
          data-agent-lineage-connector={lineage?.isLastSibling === false ? 'branch' : 'last'}
          className="pointer-events-none absolute bottom-[-1px] left-[13px] top-[-1px] w-3"
        >
          <span
            className={cn(
              'absolute left-0 border-l-[1.5px] border-muted-foreground/45 dark:border-muted-foreground/35',
              lineage?.isFirstSibling ? 'top-[-0.9rem]' : 'top-[-1px]',
              lineage?.isLastSibling
                ? lineage?.isFirstSibling
                  ? 'h-[1.6rem]'
                  : 'h-[calc(0.7rem+1px)]'
                : 'bottom-[-1px]'
            )}
          />
          <span className="absolute left-0 top-[0.7rem] w-1.5 border-t-[1.5px] border-muted-foreground/45 dark:border-muted-foreground/35" />
        </span>
      ) : null}
      <div className="flex items-center gap-1.5">
        {/* Why: state dot sits in the leading gutter so the eye can scan one column for row state. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className="inline-flex shrink-0 items-center justify-center"
              aria-label={dotTooltipLabel}
            >
              <AgentStateDot
                state={dotState}
                size={stateDotSize}
                title={null}
                progress={presentation.progress}
                unread={isUnvisited}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {dotTooltipLabel}
          </TooltipContent>
        </Tooltip>
        {/* Why: subagent rows skip the icon — agentType holds a child's name, which AgentTypeIcon would draw as a misleading letter; nesting conveys identity. */}
        {!hideIdentityIcon && agent.rowSource !== 'subagent' && (
          <span className="inline-flex shrink-0" title={identityTitle}>
            <AgentTypeIcon
              agentType={agent.agentType}
              executionHostId={executionHostId}
              size={14}
            />
          </span>
        )}
        {(showModel && model) || elsewhere ? (
          // Why: title and chip split only what the fixed controls leave, so neither can push out the Send button.
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {label}
            {elsewhere ? <AgentElsewhereLabel label={elsewhere} highlighted={highlighted} /> : null}
            {childCountBadge}
            {showModel && model ? (
              <span
                className={cn(
                  'min-w-0 max-w-24 truncate font-mono text-3xs text-muted-foreground/70',
                  elsewhere && 'shrink-99'
                )}
                title={model}
              >
                {model}
              </span>
            ) : null}
          </span>
        ) : (
          <>
            {label}
            {childCountBadge}
          </>
        )}
        <DashboardAgentRowTrailingControls
          paneKey={agent.paneKey}
          relativeTimestamp={relativeTimestamp}
          childAgentCount={childAgentCount}
          childAgentsExpanded={childAgentsExpanded}
          onToggleChildAgents={onToggleChildAgents}
          expanded={expanded}
          hideExpand={hideExpand}
          dismissAs={agent.rowSource === 'subagent' ? 'none' : dismissAs}
          sendTargetStatus={sendTargetStatus}
          onDismiss={onDismiss}
          onToggleExpanded={handleToggleExpanded}
          onSendTargetClick={onSendTargetClick}
        />
      </div>
      <DashboardAgentRowToolStep
        expanded={expanded}
        showsTool={showsTool}
        reservesHeight={isWorking}
        toolName={toolName}
        toolInput={toolInput}
        statusLabel={
          stoppingLabel ??
          (presentation.attention ? programStatusAttentionLine(presentation.attention) : null) ??
          (presentation.userAttention ? (
            <span
              className="font-medium text-unread"
              title={userAttentionLine(presentation.userAttention)}
            >
              {userAttentionLine(presentation.userAttention)}
            </span>
          ) : null) ??
          // A blocked row (auth) shows no tool line, so the program's block stands in for it.
          (agent.state === 'blocked' && agent.entry.programStatus?.state === 'blocked'
            ? programStatusAttentionLine({
                ...(agent.entry.programStatus.kind ? { kind: agent.entry.programStatus.kind } : {}),
                ...(presentation.message ? { message: presentation.message } : {})
              })
            : null)
        }
      />
      <DashboardAgentRowMessage
        expanded={expanded}
        isInterrupted={isInterrupted}
        stoppedByUser={agentMainAgentVerdict(agent.entry) === 'cancellation'}
        lastAssistantMessage={lastAssistantMessage}
      />
    </div>
  )
})

export default DashboardAgentRow
