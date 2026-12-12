import { useTranslate } from '@/i18n/use-translate'
import { commandDetailTupleOf } from '../../../../../../shared/agent-session/background-tasks/agent-session-command-details'
import { workerDockKindLabel } from './dock/worker-dock-labels'
import { useMemo } from 'react'
import type { AgentSessionBackgroundTask } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type {
  AgentChildRowContext,
  AgentChildRowModel
} from '../../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  agentChildRowName,
  agentChildRowDetailText
} from '@/components/agent/status/agent-child-row-text'
import { compareWorkerDockEntries } from '../../../../../../shared/orchestration/dock/worker-dock'
import { backgroundTaskRowStopId } from '../../../../../../shared/agent-status/presentation/background-tasks/background-task-roster'
import { structuredSessionBackgroundTaskGroups } from './background-task-roster'
import { useWorkerDockStructuralValue } from './dock/NativeChatWorkerDockFrame'
import { WorkerDockRoster } from './dock/WorkerDockRoster'
import type { WorkerDockElsewhereEntry } from '../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import type {
  SessionBoundTerminal,
  SessionBoundTerminalTarget
} from './dock/session-bound-terminals'

/** A provider row's dock state, one projection for its row and the chip's count alike. */
function providerRowState(row: AgentChildRowModel): WorkerDockRowView['state'] {
  switch (row.displayState) {
    case 'failed':
      return 'failed'
    case 'interrupted':
      return 'unexpected'
    case 'idle':
    case 'done':
      return 'idle'
    case 'unverifiable':
      return 'unavailable'
    case 'waiting':
    case 'blocked':
      return 'coordinator'
    case 'monitoring':
    case 'working':
      return 'running'
  }
}

function workerChildren(row: AgentChildRowModel): AgentChildRowModel[] {
  return [row, ...row.owned.flatMap(workerChildren)]
}

export function NativeChatBackgroundTasksStatus(liveProps: {
  tasks: readonly AgentSessionBackgroundTask[]
  settledTasks: readonly AgentSessionBackgroundTask[]
  /** The host's child views, when it publishes them; rows then read these instead of the tasks. */
  childViews?: readonly AgentChildWorkView[]
  /** Use the sidebar’s parent context to qualify child state; without it, trust reported live claims. */
  childRowContext?: AgentChildRowContext
  supportsTaskStop: boolean
  /** Offer untargeted Stop only when the provider can perform it. */
  offersStopAll: boolean
  /** Some running work is not listed, so the rows are not the whole roster. */
  incomplete?: boolean
  /** The worker read failed. */
  unavailable?: boolean
  stoppingTaskIds: ReadonlySet<string>
  stoppingAll: boolean
  /** Let monitoring speak only when idle; a running turn owns the indicator. */
  indicatorActive: boolean
  isVisible: boolean
  /** Parent-owned expansion survives temporary empty rosters, which unmount this strip and flush settled rows. */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onStop: (taskId?: string) => void
  /** Open a listed agent's own view. */
  onShowAgent?: (providerId: string) => void
  onShowProviderDetails?: (row: WorkerDockRowView, opener: HTMLElement) => void
  /** The agent whose view the pane shows. */
  currentAgentId?: string | null
  workerRows?: ReadonlyMap<string, WorkerDockRowView>
  workerIdentities?: readonly {
    id: string
    /** Absent on an orchestration worker's identity. */
    kind?: string
    state: WorkerDockRowView['state']
    changedAt: number | null
    settlement: string | null
    ownerActionsAvailable: boolean
  }[]
  sessionId?: string
  onOpenWorker?: (row: WorkerDockRowView, opener: HTMLElement) => void
  onWorkerAction?: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onClearAll?: () => void
  loadWindow?: (anchor: string) => Promise<void>
  /** Work running in chats this chat handed work to (read-only rows). */
  elsewhere?: readonly WorkerDockElsewhereEntry[]
  onOpenElsewhere?: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
  /** Terminal tabs explicitly bound to this session via --parent-session. */
  boundTerminals?: readonly SessionBoundTerminal[]
  onOpenBoundTerminal?: (target: SessionBoundTerminalTarget) => void
  onCloseBoundTerminal?: (tabId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const props = useWorkerDockStructuralValue(liveProps)
  const groups = useMemo(
    () =>
      structuredSessionBackgroundTaskGroups(
        props.tasks,
        props.settledTasks,
        props.childViews,
        props.childRowContext
      ),
    [props.tasks, props.settledTasks, props.childViews, props.childRowContext]
  )
  const holdingStructure = props !== liveProps
  const countGroups = useMemo(
    () =>
      holdingStructure
        ? structuredSessionBackgroundTaskGroups(
            liveProps.tasks,
            liveProps.settledTasks,
            liveProps.childViews,
            liveProps.childRowContext
          )
        : groups,
    [
      holdingStructure,
      liveProps.tasks,
      liveProps.settledTasks,
      liveProps.childViews,
      liveProps.childRowContext,
      groups
    ]
  )
  const countIdentities = useMemo(
    () => [
      ...(liveProps.workerIdentities ?? []),
      ...(liveProps.boundTerminals ?? []).map((terminal) => {
        const state: WorkerDockRowView['state'] = terminal.running ? 'running' : 'idle'
        return { id: `bound-terminal:${terminal.tabId}`, kind: 'command', state }
      }),
      ...countGroups.flatMap((group) =>
        group.tasks
          .flatMap(({ row }) => workerChildren(row))
          .map((row) => ({
            id: `${row.kind}:${row.id}`,
            kind: row.kind,
            state: providerRowState(row)
          }))
      )
    ],
    [liveProps.workerIdentities, liveProps.boundTerminals, countGroups]
  )
  const boundTerminalRows = useMemo(
    (): WorkerDockRowView[] =>
      (props.boundTerminals ?? []).map((terminal) => ({
        id: `bound-terminal:${terminal.tabId}`,
        dispatchId: terminal.tabId,
        source: props.sessionId ?? '',
        kind: 'command',
        name: t('components.native-chat.workerDock.terminal', 'Terminal'),
        title: terminal.title,
        model: null,
        state: terminal.running ? 'running' : 'idle',
        changedAt: terminal.createdAt,
        startedAt: terminal.createdAt,
        reason: null,
        settlement: null,
        resultId: null,
        stoppable: !terminal.isPinned,
        ownerActionsAvailable: true,
        boundTerminal: {
          tabId: terminal.tabId,
          worktreeId: terminal.worktreeId,
          leafId: terminal.leafId,
          ...(terminal.executionHostId ? { executionHostId: terminal.executionHostId } : {})
        }
      })),
    [props.boundTerminals, props.sessionId, t]
  )
  const providerRows = useMemo(() => {
    const views = new Map(props.childViews?.map((view) => [view.id, view]))
    return groups.flatMap((group) =>
      group.tasks
        .flatMap(({ row }) => workerChildren(row))
        .map((row): WorkerDockRowView => {
          const view = views.get(row.id)
          const state = providerRowState(row)
          return {
            id: JSON.stringify([
              props.sessionId ?? '',
              row.kind,
              view
                ? `${row.id}:${view.invocation.invocationId}:${view.invocation.generation}`
                : row.id
            ]),
            dispatchId: row.id,
            source: props.sessionId ?? '',
            kind: row.kind,
            name: view?.name ?? row.agentType ?? workerDockKindLabel(t, row.kind),
            title:
              view?.description ??
              agentChildRowName(row) ??
              agentChildRowDetailText(row, Date.now()),
            model: row.model ?? null,
            state,
            changedAt: view?.settledAt ?? row.firstObservedAt ?? null,
            startedAt: row.firstObservedAt || null,
            reason:
              state === 'failed' || state === 'unexpected' ? (view?.lastMessage ?? null) : null,
            settlement: null,
            resultId: null,
            stoppable: backgroundTaskRowStopId(row, props.supportsTaskStop) !== null,
            providerId: row.providerId,
            ...(view && row.kind === 'command'
              ? { commandDetail: commandDetailTupleOf(view) }
              : {}),
            // Stopped through this chat's own session, which a remote chat reaches too; only
            // orchestration workers carry the desktop-local owner gate.
            ownerActionsAvailable: true
          }
        })
    )
  }, [groups, props.childViews, props.sessionId, props.supportsTaskStop, t])
  const rows = useMemo(
    () =>
      new Map([
        ...(props.workerRows ?? []),
        ...boundTerminalRows.map((row) => [row.id, row] as const),
        ...providerRows.map((row) => [row.id, row] as const)
      ]),
    [props.workerRows, boundTerminalRows, providerRows]
  )
  const identities = useMemo(
    () =>
      [...(props.workerIdentities ?? []), ...boundTerminalRows, ...providerRows].sort(
        compareWorkerDockEntries
      ),
    [props.workerIdentities, boundTerminalRows, providerRows]
  )
  return (
    <WorkerDockRoster
      rows={rows}
      identities={identities}
      countIdentities={countIdentities}
      visible={props.isVisible}
      incomplete={props.incomplete}
      unavailable={props.unavailable}
      stopAll={
        props.offersStopAll
          ? { pending: props.stoppingAll, onStop: () => props.onStop() }
          : undefined
      }
      // Open or closed is the user's own choice, never part of the structure a gesture holds:
      // the toggle always reads and sets the live value.
      expanded={liveProps.expanded}
      onExpandedChange={liveProps.onExpandedChange}
      pending={
        new Set([
          ...props.stoppingTaskIds,
          ...[...rows.values()]
            .filter((row) => row.providerId && props.stoppingTaskIds.has(row.providerId))
            .map((row) => row.id)
        ])
      }
      onOpen={(row, opener) => {
        if (row.boundTerminal) {
          props.onOpenBoundTerminal?.(row.boundTerminal)
        } else if (row.kind === 'worker') {
          props.onOpenWorker?.(row, opener)
        } else if (row.kind !== 'agent' || row.settlement) {
          // Only an agent's activity streams into the conversation, filed under the provider's id.
          props.onShowProviderDetails?.(row, opener)
        } else if (row.providerId) {
          props.onShowAgent?.(row.providerId)
        }
      }}
      onAction={(row, action) => {
        if (row.boundTerminal && action === 'stop') {
          props.onCloseBoundTerminal?.(row.boundTerminal.tabId)
        } else if (row.kind === 'worker' || action === 'clear') {
          props.onWorkerAction?.(row, action)
        } else if (action === 'stop' && row.providerId) {
          props.onStop(row.providerId)
        }
      }}
      onClearAll={() => props.onClearAll?.()}
      loadWindow={props.loadWindow}
      elsewhere={props.elsewhere}
      onOpenElsewhere={props.onOpenElsewhere}
    />
  )
}
