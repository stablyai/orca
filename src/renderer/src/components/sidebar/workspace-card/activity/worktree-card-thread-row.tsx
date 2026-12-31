import type { HTMLAttributes, ReactNode } from 'react'
import { Activity, Moon } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import { AgentWaitReasonLabel } from '@/components/agent/status/AgentWaitReasonLabel'
import { agentRowTimeAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { useAgentRowConversationNaming } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { useAgentSendTargetRow } from '@/components/dashboard/rows/use-agent-send-target-row'
import { DashboardAgentChildDisclosure } from '@/components/dashboard/rows/DashboardAgentChildDisclosure'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { useTranslate } from '@/i18n/use-translate'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { cn } from '@/lib/class-names'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { useNow } from '@/lib/window-activity/use-now'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { resolveAgentWaitReasonDisplay } from '#shared/agent-status/wait-reason/agent-wait-reason-presentation'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import { RowDoneButton } from '../../threads/unified/RowDoneButton'
import { useAgentRowMenuTrigger } from '../../workspace-actions/context-menu/agent-row-menu-target'
import { CardHostBadge } from '../host/CardHostBadge'
import { WorktreeCardNotificationsMutedBadge } from '../identity/WorktreeCardNotificationsMutedBadge'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { SlotLineSignal } from '../slots/worktree-card-slot-signal'
import { buildSlotAgentSignals } from '../slots/worktree-card-slot-agent-signals'
import {
  CardWorkingSpinner,
  WorktreeCardSlot,
  WorktreeCardStatusPill
} from '../slots/WorktreeCardSlot'
import {
  getWorktreeCardFrameGeometry,
  WORKTREE_CARD_SURFACE_CLASS_NAME
} from '../surface/worktree-card-frame-geometry'
import { AgentMarkIcon } from './AgentMarkIcon'
import CacheTimer, { usePromptCacheCountdownForPane } from './CacheTimer'
import { getCompactAgentStatus } from './worktree-card-compact-agent-row'

/** What every thread row takes from the workspace they share. */
export type ThreadRowLook = {
  card: Pick<
    WorktreeCardController,
    | 'worktree'
    | 'hostContextLabel'
    | 'newCardStyle'
    | 'newCardStyleV2'
    | 'showStatus'
    | 'isMultiSelected'
    | 'isActiveSurface'
    | 'contentIndent'
    | 'flushSurface'
    | 'onSelectionGesture'
  >
  offline: boolean
  sleeping: boolean
  /** Shows the agents' last messages, as full agent rows do. */
  full: boolean
  /** The thread last in front. */
  lastKey: string | null
  /** A press on the list option opens that thread, not the card of a tab in front. */
  takesPress: boolean
  /** The workspace is open on something that has no row, such as a file. */
  marksLast: boolean
  unreadRoots: ReadonlySet<string>
  /** What the folder itself says and no agent does; the thread last in front says it. */
  folder: { unread: boolean; attention: 'needs' | 'failed' | null; browserPrompt: boolean }
}

/** What the folder says and no agent does. */
function FolderMarks({ look: { card, folder } }: { look: ThreadRowLook }): React.JSX.Element {
  const t = useTranslate()
  const promptLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  return (
    <>
      {folder.browserPrompt ? (
        <span role="img" aria-label={promptLabel} title={promptLabel} className="shrink-0">
          <AgentQuestionIcon className="size-3.5" />
        </span>
      ) : null}
      {folder.attention && card.newCardStyle && card.showStatus ? (
        <WorktreeCardStatusPill
          signal={folder.attention === 'needs' ? { kind: 'needs', count: 1 } : { kind: 'failed' }}
        />
      ) : null}
    </>
  )
}

/** One thread drawn as a card of its own, on the columns of the workspace cards around it. */
export function ThreadRowCard({
  look,
  rowKey,
  selected,
  title,
  tooltip,
  unread: ownUnread = false,
  dot,
  end,
  below,
  className,
  onOpen,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'onClick'> & {
  onOpen: () => void
  look: ThreadRowLook
  rowKey: string
  selected: boolean
  title: ReactNode
  tooltip?: string
  unread?: boolean
  dot?: AgentDotState
  end: ReactNode
  below: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { card } = look
  const speaksForFolder = look.lastKey === rowKey
  const unread =
    ownUnread || look.unreadRoots.has(rowKey) || (speaksForFolder && look.folder.unread)
  const lane = !card.newCardStyleV2 && card.showStatus
  // Only while no agent says so, or this row would repeat another's.
  const attention = speaksForFolder && card.showStatus ? look.folder.attention : null
  const laneDot = attention === 'needs' ? 'permission' : (attention ?? dot)
  const { cardStyle, parentContentMarginLeft } = getWorktreeCardFrameGeometry({
    flushSurface: card.flushSurface === true,
    contentIndent: card.contentIndent ?? 0,
    statusLane: card.newCardStyle && lane,
    newCardStyle: card.newCardStyleV2
  })
  const active = selected ? 'primary' : look.marksLast && speaksForFolder ? 'secondary' : undefined
  return (
    <div
      {...props}
      title={tooltip}
      data-shared-home-thread={rowKey}
      data-option-press-target={speaksForFolder && look.takesPress ? '' : undefined}
      data-worktree-card-surface="true"
      data-worktree-card-v2={card.newCardStyleV2 ? '' : undefined}
      data-worktree-card-active={active}
      // A plain click also selects the open folder, which must not ring the threads beside it.
      data-worktree-card-selected={
        (card.isMultiSelected && !active && !card.isActiveSurface) || undefined
      }
      role="treeitem"
      aria-current={selected || undefined}
      onClick={(event) => {
        // Modifier clicks select the folder for batch actions, as they do on other cards.
        if (card.onSelectionGesture?.(event, card.worktree)) {
          event.preventDefault()
          return
        }
        onOpen()
      }}
      className={cn(
        WORKTREE_CARD_SURFACE_CLASS_NAME,
        'agent-disclosure-row group/compact-agent-row w-[calc(100%-0.25rem)]',
        card.newCardStyleV2 ? 'py-1.5' : 'pt-1.25 pb-1.5',
        card.newCardStyleV2 && 'pr-2',
        !active && 'worktree-sidebar-card-hover',
        active && card.isMultiSelected && 'ring-1 ring-worktree-sidebar-ring/35',
        look.offline && 'opacity-60',
        className
      )}
      style={cardStyle}
    >
      <div
        className="flex items-start gap-1"
        style={parentContentMarginLeft < 0 ? { marginLeft: parentContentMarginLeft } : undefined}
        data-worktree-sleeping-dim={card.newCardStyle && look.sleeping ? '' : undefined}
      >
        {lane ? (
          <span
            className={cn(
              'flex h-5 shrink-0 items-center justify-center',
              card.newCardStyle ? 'mr-0.5 w-5' : 'w-3.5'
            )}
          >
            {laneDot ? <AgentStateDot state={laneDot} size="sm" unread={unread} /> : null}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className={cn(
                'min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground',
                unread && 'font-semibold'
              )}
            >
              {unread ? (
                <span className="sr-only">
                  {t('auto.components.sidebar.WorktreeTitleInlineRename.2f42ae024f', 'Unread:')}
                </span>
              ) : null}
              {title}
            </span>
            <WorktreeCardNotificationsMutedBadge worktreeId={card.worktree.id} />
            {speaksForFolder ? <FolderMarks look={look} /> : null}
            <span className="inline-flex shrink-0 items-center pr-1.5">{end}</span>
          </div>
          <div className="flex min-h-4 min-w-0 items-center gap-1.5 pr-1.5 text-[11px] leading-none text-muted-foreground">
            {below}
            {card.hostContextLabel ? (
              <span className="ml-auto inline-flex shrink-0">
                <CardHostBadge
                  card={{ worktree: card.worktree, repo: undefined }}
                  label={card.hostContextLabel}
                />
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

const LIVE_KINDS: ReadonlySet<SlotLineSignal['kind']> = new Set(['needs', 'failed', 'working'])

/** The row's right end: what its agent is doing, else when it last did something. */
function AgentRowStatus({
  look,
  agent,
  signal: { kind, monitoring },
  now,
  unread
}: {
  look: ThreadRowLook
  agent: DashboardAgentRow
  signal: SlotLineSignal
  now: number
  unread: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { newCardStyle, showStatus } = look.card
  const sleepingLabel = t('auto.components.sidebar.WorktreeCardStatusSlot.sleeping', 'Sleeping')
  const time = (
    <WorktreeCardSlot
      signal={look.offline ? { kind: 'offline' } : { kind: 'time', at: agentRowTimeAt(agent) }}
      now={now}
      timeTone={unread ? 'unread' : undefined}
    />
  )
  if (look.offline || !showStatus || !newCardStyle) {
    return time
  }
  if (kind === 'needs' || kind === 'failed') {
    return <WorktreeCardStatusPill signal={kind === 'needs' ? { kind, count: 1 } : { kind }} />
  }
  if (kind === 'working') {
    return (
      <span
        role="img"
        aria-label={
          monitoring
            ? t('sidebar.cardSlot.monitoring', 'Monitoring')
            : t('sidebar.cardSlot.working', 'Working')
        }
        className="inline-flex min-w-[2.5em] shrink-0 items-center justify-end text-3xs"
      >
        {monitoring ? (
          <Activity aria-hidden className="size-3 text-agent-working-text" strokeWidth={2.4} />
        ) : (
          <CardWorkingSpinner />
        )}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      {look.sleeping ? (
        <span role="img" aria-label={sleepingLabel} title={sleepingLabel}>
          <Moon aria-hidden className="size-3 text-muted-foreground" />
        </span>
      ) : null}
      {time}
    </span>
  )
}

/** An agent's own row where its folder has no card: it opens, marks and closes only that agent. */
export function ThreadAgentRow({
  look,
  agent,
  showModel,
  isUnvisited,
  isFocusedPane,
  parentConversationDescription,
  onActivate,
  childAgentCount,
  childAgentsExpanded,
  collapsedChildAgentsState,
  onToggleChildAgents,
  sendTargetStatus,
  sendTargetDisabledReason,
  onSendTargetClick,
  onArchive,
  archiveRunning
}: {
  look: ThreadRowLook
  agent: DashboardAgentRow
  showModel: boolean
  isUnvisited: boolean
  isFocusedPane: boolean
  parentConversationDescription?: string
  onActivate: (tabId: string, paneKey: string) => void
  childAgentCount?: number
  childAgentsExpanded: boolean
  collapsedChildAgentsState?: AgentDotState
  onToggleChildAgents?: () => void
  sendTargetStatus?: 'eligible' | 'disabled' | 'sending'
  sendTargetDisabledReason?: string
  onSendTargetClick?: (paneKey: string) => void
  onArchive?: (paneKey: string) => void
  archiveRunning: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { name, forked } = useAgentRowConversationNaming(agent)
  const now = useNow(30_000)
  const cacheTimer = usePromptCacheCountdownForPane(agent.paneKey, true)
  const open = (): void => {
    onActivate(agent.tab.id, agent.activationPaneKey ?? agent.paneKey)
    void viewClaudeAgentFromRow(agent)
  }
  const menuTrigger = useAgentRowMenuTrigger(agent, open, sendTargetStatus)
  const sendTargetRow = useAgentSendTargetRow(agent.paneKey, sendTargetStatus, onSendTargetClick)
  const title = name || getAgentRowPrimaryText(agent.entry) || t('threads.untitled', 'New thread')
  const rowProgram = resolveRowProgramStatus(agent)
  const waitReason = resolveAgentWaitReasonDisplay({
    entry: agent.entry,
    state: agent.state,
    presentation: rowProgram.presentation
  })
  const message =
    !waitReason && look.full
      ? getCompactAgentStatus(agent, now, undefined, rowProgram.presentation, t)
      : null
  const model = showModel ? agent.entry.model?.trim() : undefined
  const { signal } = buildSlotAgentSignals([agent], [isUnvisited]).lines[0]
  const selected = look.card.isActiveSurface && isFocusedPane
  const status = (
    <AgentRowStatus look={look} agent={agent} signal={signal} now={now} unread={isUnvisited} />
  )
  const detailText = waitReason ?? message
  return (
    <ThreadRowCard
      look={look}
      rowKey={agent.paneKey}
      selected={selected}
      title={forked && name ? <ForkMarkedName name={name} /> : title}
      tooltip={sendTargetDisabledReason ?? (detailText ? `${title} - ${detailText}` : title)}
      unread={isUnvisited}
      dot={rowProgram.dotStateOverride ?? agentRowDisplayDotState(agent)}
      className={cn(
        sendTargetStatus === 'sending' && 'cursor-progress opacity-75',
        sendTargetStatus === 'disabled' && 'cursor-default opacity-60'
      )}
      data-workspace-agent-row=""
      data-agent-send-target={sendTargetStatus}
      {...menuTrigger}
      onClickCapture={sendTargetRow.onClickCapture}
      onMouseDown={sendTargetRow.onMouseDown}
      onOpen={open}
      aria-level={(agent.lineage?.depth ?? 0) + 1}
      aria-expanded={onToggleChildAgents ? childAgentsExpanded : undefined}
      aria-description={parentConversationDescription}
      end={
        onArchive && sendTargetStatus === undefined ? (
          <RowDoneButton
            hoverOnly
            running={archiveRunning}
            onArchive={() => onArchive(agent.paneKey)}
            time={status}
          />
        ) : (
          status
        )
      }
      below={
        <>
          <span
            className="inline-flex size-3.5 shrink-0 items-center justify-center"
            title={formatAgentTypeLabel(agent.agentType)}
          >
            <AgentMarkIcon agentType={agent.agentType} active={LIVE_KINDS.has(signal.kind)} />
          </span>
          {waitReason ? (
            <AgentWaitReasonLabel reason={waitReason} highlighted={selected} />
          ) : message ? (
            <span className="min-w-0 flex-1 truncate leading-3.5">{message}</span>
          ) : null}
          {cacheTimer ? (
            <CacheTimer startedAt={cacheTimer.startedAt} ttlMs={cacheTimer.ttlMs} />
          ) : null}
          {model ? (
            <span className="min-w-0 max-w-24 truncate font-mono text-3xs" title={model}>
              {model}
            </span>
          ) : null}
          {onToggleChildAgents ? (
            <DashboardAgentChildDisclosure
              childAgentCount={childAgentCount}
              childAgentsExpanded={childAgentsExpanded}
              onToggleChildAgents={onToggleChildAgents}
              timestamp={
                <span className="inline-flex items-center gap-0.5 text-3xs tabular-nums">
                  {collapsedChildAgentsState ? (
                    <AgentStateDot state={collapsedChildAgentsState} size="sm" />
                  ) : null}
                  +{childAgentCount}
                </span>
              }
            />
          ) : null}
        </>
      }
    />
  )
}
