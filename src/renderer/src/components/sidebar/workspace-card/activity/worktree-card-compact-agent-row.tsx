import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'
import React, { useCallback, useState } from 'react'
import { DashboardAgentChildDisclosure } from '@/components/dashboard/rows/DashboardAgentChildDisclosure'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { AgentChildRowContent } from '@/components/agent/status/AgentChildRowContent'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { cn } from '@/lib/class-names'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { useClaudeAgentRowView } from '@/components/dashboard/rows/use-claude-agent-row-view'
import { useAgentSendTargetRow } from '@/components/dashboard/rows/use-agent-send-target-row'
import { agentRowDisplayDotState as getAgentDotState } from '#shared/agent-row-dot-state'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { useAgentRowConversationNaming } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { forkMarkedNameText } from '@/components/native-chat/fork/fork-marked-name-text'
import { agentRowTimeAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import CacheTimer, { usePromptCacheCountdownForPane } from './CacheTimer'
import { agentNoUpdateText } from '@/lib/agent-status/presentation/agent-no-update-text'
import { useNow, useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { translate } from '@/i18n/i18n'
import { compactAgentStatusLine } from '#shared/agent-status/presentation/agent-compact-status'
import { getCompactAgentLineOrder } from './worktree-card-compact-agent-line-order'
import type { ProgramStatusPresentation } from '#shared/program-status/presentation'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { RowDoneButton } from '../../threads/unified/RowDoneButton'
import { useAgentRowMenuTrigger } from '../../workspace-actions/context-menu/agent-row-menu-target'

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
  hideIcon: boolean,
  lastAssistantMessageOverride?: string,
  presentation: ProgramStatusPresentation = resolveRowProgramStatus(agent).presentation,
  t?: Translate
): string {
  const status = getCompactAgentStatus(agent, now, lastAssistantMessageOverride, presentation, t)
  if (status) {
    return status
  }
  // The provider icon already names the agent.
  if (!hideIcon) {
    return ''
  }
  // Why: child rows without descriptions use their role as primary text; repeating its formatted label adds no information.
  if (agent.rowSource === 'subagent' && agent.entry.prompt?.trim() === agent.agentType.trim()) {
    return ''
  }
  return formatAgentTypeLabel(agent.agentType)
}

/** Beside a model chip the line asks for its title's full width. The status after it takes what is left,
 *  or drops whole onto a clipped second line when that is under 2.5rem. */
function classesBesideModelChip(
  hasChip: boolean,
  titleTrails: boolean
): { line?: string; lead?: string; trail?: string } {
  if (!hasChip) {
    return {}
  }
  const lead = 'max-w-full shrink-0 truncate'
  // "Stopping…" leads its line, so the title trails there.
  return titleTrails
    ? { line: 'flex flex-auto', lead, trail: 'min-w-0 flex-auto truncate' }
    : {
        line: 'flex h-[1lh] flex-auto flex-wrap',
        lead,
        // The percentage keeps this minimum out of the line's own size, so a status never costs the chip its place.
        trail: 'w-0 min-w-[min(2.5rem,100%)] flex-1 truncate'
      }
}

/** Starts with a no-break space, which also shows where the status is its own flex item. */
const STATUS_SEPARATOR = '\u00a0- '

function CompactAgentTime({
  at,
  highlighted,
  now
}: {
  at: number
  highlighted: boolean
  now?: number
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const shortTime = useNowSnapshot(
    30_000,
    (tick) => formatUiShortTimeAgo(at, intlLocale, now ?? tick),
    now === undefined
  )
  return (
    <span
      className={cn(
        'min-w-6 shrink-0 text-right text-3xs tabular-nums',
        highlighted ? 'text-foreground/80' : 'text-muted-foreground/85'
      )}
    >
      {shortTime}
    </span>
  )
}

type CompactAgentRowProps = {
  showModel?: boolean
  agent: DashboardAgentRowData
  now?: number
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
  /** Unified sidebar only. */
  onArchive?: (paneKey: string) => void
  archiveRunning?: boolean
}

export const CompactAgentRow = React.memo(function CompactAgentRow({
  agent,
  showModel = true,
  now: fixedNow,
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
  onArchive,
  archiveRunning
}: CompactAgentRowProps) {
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
  const currentMessage = agentShownMessage(agent.entry.lastAssistantMessage).trim()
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
  const needsTime = agent.state === 'unverifiable' || agent.childRow?.detail?.kind === 'no-update'
  const clock = useNow(30_000, fixedNow === undefined && needsTime)
  const now = fixedNow ?? clock
  const order = agent.childRow
    ? null
    : getCompactAgentLineOrder(
        agent,
        primary,
        getCompactAgentSecondary(agent, now, hideIcon, stableMessage, presentation, t),
        t
      )
  const shownText = (text: string): string =>
    forkNamed && text === primary ? forkMarkedNameText(t, text) : text
  const shownNode = (text: string): React.ReactNode =>
    forkNamed && text === primary ? <ForkMarkedName name={text} /> : text
  const model = agent.entry.model?.trim() ?? ''
  const showModelChip = showModel && model !== ''
  // The chip gives way to a long title, so every tooltip keeps the model reachable.
  const modelTitleSuffix = showModelChip ? ` · ${model}` : ''
  const rowTitle = order
    ? `${shownText(order.leadingText)}${order.trailingText ? ` - ${shownText(order.trailingText)}` : ''}${modelTitleSuffix}`
    : undefined
  const at = agentRowTimeAt(agent)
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
  const archive =
    onArchive && sendTargetStatus === undefined ? () => onArchive(agent.paneKey) : undefined
  const timestamp =
    at === null ? null : <CompactAgentTime at={at} highlighted={highlighted} now={fixedNow} />
  // The chevron takes the time's place here, so the checkmark appears before "+N" and moves nothing at rest.
  const archiveBeforeBadges =
    archive && hasChildDisclosure && !showModelChip ? (
      <span className="inline-flex shrink-0 can-hover:-ms-1 can-hover:w-0 can-hover:overflow-hidden can-hover:focus-within:ms-0 can-hover:focus-within:w-auto can-hover:group-hover/compact-agent-row:ms-0 can-hover:group-hover/compact-agent-row:w-auto">
        <RowDoneButton running={archiveRunning} onArchive={archive} />
      </span>
    ) : null

  const besideChip = classesBesideModelChip(showModelChip, order?.trailingText === primary)
  // Focused fills wash out muted text; brighten the lead while preserving unread emphasis.
  const leadClassName = cn(
    isUnvisited ? 'font-semibold text-foreground' : 'font-normal text-foreground/80',
    highlighted && !isUnvisited && 'text-foreground',
    besideChip.lead
  )
  const trailClassName = cn(
    highlighted ? 'text-foreground/80' : 'text-muted-foreground',
    besideChip.trail
  )

  const modelChip = showModelChip ? (
    <span
      className={cn(
        'max-w-24 shrink-0 truncate font-mono text-3xs',
        highlighted ? 'text-foreground/80' : 'text-muted-foreground'
      )}
      title={model}
    >
      {model}
    </span>
  ) : null
  const line = order && (
    <span
      className={cn('min-w-0 flex-1 truncate', besideChip.line)}
      title={sendTargetDisabledReason ? undefined : rowTitle}
    >
      <span className={leadClassName}>{shownNode(order.leadingText)}</span>
      {order.trailingText && (
        <span className={trailClassName}>
          {STATUS_SEPARATOR}
          {shownNode(order.trailingText)}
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

  const rowMain = (
    <>
      {agent.childRow ? (
        <>
          {/* Share chat-strip child content so both surfaces report the same state. */}
          <AgentChildRowContent
            row={agent.childRow}
            now={now}
            leadClassName={leadClassName}
            trailClassName={trailClassName}
            separator={STATUS_SEPARATOR}
            dotTitle={sendTargetDisabledReason ? null : undefined}
            tooltipSide="right"
            lineTitle={!sendTargetDisabledReason}
            lineTitleSuffix={modelTitleSuffix}
            lineClassName={besideChip.line}
          />
          {rowBadges}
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
          {line}
          {archiveBeforeBadges}
          {rowBadges}
        </>
      )}
    </>
  )

  const childDisclosure = hasChildDisclosure ? (
    <DashboardAgentChildDisclosure
      childAgentCount={childAgentCount}
      childAgentsExpanded={childAgentsExpanded}
      onToggleChildAgents={onToggleChildAgents}
      timestamp={timestamp}
    />
  ) : null

  const rowBody = (
    <>
      {modelChip ? (
        // A chip that does not fit beside the whole title wraps to a second line, which is clipped.
        <span className="compact-agent-row-wrap flex h-6 min-w-0 flex-1 flex-wrap content-start items-center gap-x-1 overflow-y-clip">
          <span className="flex h-6 min-w-0 flex-auto items-center gap-1">{rowMain}</span>
          {modelChip}
        </span>
      ) : (
        rowMain
      )}
      {childDisclosure && archive && modelChip ? (
        // Beside a model chip the button keeps its own place before the time, so hovering moves and covers nothing.
        <span className="isolate flex shrink-0 items-center">
          {/* Its edge reaches over the time's empty side, which would take the click. */}
          <span className="z-10 flex">
            <RowDoneButton running={archiveRunning} onArchive={archive} />
          </span>
          {childDisclosure}
        </span>
      ) : childDisclosure ? (
        childDisclosure
      ) : archive ? (
        <RowDoneButton running={archiveRunning} onArchive={archive} time={timestamp} />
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
      data-focused-agent-pane={highlighted ? 'true' : undefined}
      data-current={view?.current ? 'true' : undefined}
      aria-current={view?.current ? 'true' : undefined}
      aria-description={parentConversationDescription}
      data-agent-send-target={sendTargetStatus}
      role={agent.lineage ? 'treeitem' : undefined}
      aria-level={agent.lineage ? agent.lineage.depth + 1 : undefined}
      aria-expanded={hasChildDisclosure ? childAgentsExpanded : undefined}
      title={
        sendTargetDisabledReason ? `${sendTargetDisabledReason}${modelTitleSuffix}` : undefined
      }
    >
      {rowBody}
    </div>
  )
})
