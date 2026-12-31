import { useTranslate, type Translate } from '@/i18n/use-translate'
import { subagentMessageText } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { workerDockAgentFacts } from './dock/worker-dock-agent-facts'
import { commandDetailTupleOf } from '../../../../../../shared/agent-session/background-tasks/agent-session-command-details'
import { workerDockKindLabel } from './dock/worker-dock-labels'
import type { StructuredSessionRunningCommand } from '#shared/agent-session/view/structured-session-foreground-commands'
import { useMemo } from 'react'
import {
  finishedWorkCounts,
  workflowRunFailureCount,
  workflowRunReason,
  workflowRunView,
  type WorkflowRunView
} from '../../../../../../shared/agent-status/presentation/workflow-run-view'
import type { AgentSessionBackgroundTask } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type {
  AgentChildRowContext,
  AgentChildRowModel
} from '../../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  agentChildRowName,
  agentChildRowDetailText
} from '@/lib/agent-status/presentation/agent-child-row-text'
import { compareWorkerDockEntries } from '../../../../../../shared/orchestration/dock/worker-dock'
import { structuredRunningChildWork } from '../../../../../../shared/agent-status/child-work/agent-child-work-listing'
import { backgroundTaskRowStopId } from '../../../../../../shared/agent-status/presentation/background-tasks/background-task-roster'
import { structuredSessionBackgroundTaskGroups } from './background-task-roster'
import { useWorkerDockStructuralValue } from './dock/NativeChatWorkerDockFrame'
import { WorkerDockRoster } from './dock/WorkerDockRoster'
import { compareWorkerDockCardRows } from './dock/worker-dock-card-order'
import type { WorkerDockIdentity } from './dock/worker-dock-groups'
import type { SummaryIdentity } from './dock/worker-dock-summary'
import type { WorkerDockElsewhereEntry } from '../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import type { WorkerDockExpandedDetail } from './dock/worker-dock-open'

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

/** A workflow row's dock state reads its run: a stopped run is not a failure, while a run that
 *  ended with failed agents keeps them in sight. */
function workflowRowState(
  row: AgentChildRowModel,
  run: WorkflowRunView
): WorkerDockRowView['state'] {
  switch (run.state) {
    case 'running':
      return providerRowState(row)
    case 'failed':
      return 'failed'
    case 'done':
      return run.failed > 0 ? 'failed' : 'idle'
    // Over, so never running; its marks draw the grey ring instead of the green dot.
    case 'stopped':
      return 'idle'
    case 'unknown':
      return 'unavailable'
  }
}

/** Each row's run, read against what the row can still vouch for, and what it counts for once over. */
function childStandings(
  views: readonly AgentChildWorkView[] | undefined,
  rows: readonly AgentChildRowModel[],
  lastSendAt: number | undefined,
  clockOffsetMs = 0
) {
  const byId = new Map(views?.map((view) => [view.id, view]))
  const listed = new Set(structuredRunningChildWork(views ?? []))
  return new Map(
    rows.flatMap((row) => {
      const view = byId.get(row.id)
      if (!view) {
        return []
      }
      const run = workflowRunView(view, {
        unverifiable: row.displayState === 'unverifiable',
        clockOffsetMs
      })
      const ended = !listed.has(view)
      const finished = ended ? finishedWorkCounts(view, run, lastSendAt) : undefined
      return run || ended ? [[row.id, { view, run, ended, finished }] as const] : []
    })
  )
}

/** What an agent's row says under its name, whichever provider runs it. */
function agentLine(
  row: AgentChildRowModel,
  view: AgentChildWorkView | undefined,
  t: Translate
): Pick<WorkerDockRowView, 'activity' | 'facts'> {
  if (row.kind !== 'agent' && row.kind !== 'workflow') {
    return {}
  }
  const facts = workerDockAgentFacts({
    model: row.model,
    effort: view?.effort,
    tokens: row.totalTokens
  })
  const says = row.detail?.kind === 'operation' || row.detail?.kind === 'message'
  const line = says && row.kind === 'agent' ? agentChildRowDetailText(row, Date.now(), t) : ''
  // A command is not Markdown: its `*`, `~` and `\(` are literal.
  const activity = row.detail?.kind === 'message' ? subagentMessageText(line) : line
  return {
    ...(activity ? { activity: activity.replace(/\s+/g, ' ') } : {}),
    ...(facts ? { facts } : {})
  }
}

function workerChildren(row: AgentChildRowModel): AgentChildRowModel[] {
  return [row, ...row.owned.flatMap(workerChildren)]
}

function childInvocationKey(id: string, view: AgentChildWorkView): string {
  return `${id}:${view.invocation.invocationId}:${view.invocation.generation}`
}

export function NativeChatBackgroundTasksStatus(liveProps: {
  tasks: readonly AgentSessionBackgroundTask[]
  settledTasks: readonly AgentSessionBackgroundTask[]
  foregroundCommands?: readonly StructuredSessionRunningCommand[]
  /** The host's child views, when it publishes them; rows then read these instead of the tasks. */
  childViews?: readonly AgentChildWorkView[]
  /** Use the sidebar’s parent context to qualify child state; without it, trust reported live claims. */
  childRowContext?: AgentChildRowContext
  /** Host time of the latest accepted send. */
  lastSendAt?: number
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
  /** Open one agent of a workflow run. */
  onShowWorkflowAgent?: (agentId: string) => void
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
  expandedWorkerDetail?: WorkerDockExpandedDetail | null
  onWorkerAction?: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onClearAll?: () => void
  loadWindow?: (anchor: string) => Promise<void>
  /** Work running in chats this chat handed work to (read-only rows). */
  elsewhere?: readonly WorkerDockElsewhereEntry[]
  onOpenElsewhere?: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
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
  const workers = liveProps.workerIdentities
  const ownCommands = liveProps.foregroundCommands
  const { countIdentities, heldStop } = useMemo(() => {
    const rows = countGroups.flatMap((group) =>
      group.tasks.flatMap(({ row }) => workerChildren(row))
    )
    const standings = childStandings(liveProps.childViews, rows, liveProps.lastSendAt)
    type Stop = { row: AgentChildRowModel; view: AgentChildWorkView; run: WorkflowRunView }
    let held: { best?: WorkerDockIdentity; stop?: Stop } | undefined =
      holdingStructure && !workers?.length && !ownCommands?.length ? {} : undefined
    const countIdentities: SummaryIdentity[] = [...(workers ?? [])]
    for (const command of ownCommands ?? []) {
      countIdentities.push({ id: command.id, kind: 'command', state: 'running', foreground: true })
    }
    for (const row of rows) {
      const found = standings.get(row.id)
      const run = found?.run
      const state = run ? workflowRowState(row, run) : providerRowState(row)
      if (!found?.ended) {
        held = undefined
      } else if (held) {
        const { view, finished } = found
        // Same session for every row, so only the last two parts of the card key break ties.
        const candidate: WorkerDockIdentity = {
          id: `${row.kind}:${JSON.stringify(childInvocationKey(row.id, view))}`,
          state: finished?.seen && state === 'failed' ? 'idle' : state,
          changedAt: view.settledAt ?? row.firstObservedAt
        }
        if (!held.best || compareWorkerDockCardRows(candidate, held.best) < 0) {
          held.best = candidate
          held.stop = run?.state === 'stopped' ? { row, view, run } : undefined
        }
      }
      countIdentities.push({
        id: `${row.kind}:${row.id}`,
        kind: row.kind,
        state,
        ended: found?.ended,
        doneAgents: found?.finished?.done,
        ...(run
          ? {
              runFailures: found.finished?.failed ?? workflowRunFailureCount(run),
              runAgents: { done: run.done, total: run.total }
            }
          : {})
      })
    }
    return { countIdentities, heldStop: held?.stop }
  }, [
    workers,
    ownCommands,
    liveProps.childViews,
    liveProps.lastSendAt,
    countGroups,
    holdingStructure
  ])
  const providerRows = useMemo(() => {
    const views = new Map(props.childViews?.map((view) => [view.id, view]))
    const standings = childStandings(
      props.childViews,
      groups.flatMap((group) => group.tasks.flatMap(({ row }) => workerChildren(row))),
      props.lastSendAt,
      props.childRowContext?.hostClockOffsetMs
    )
    return groups.flatMap((group) =>
      group.tasks
        .flatMap(({ row }) => workerChildren(row))
        .map((row): WorkerDockRowView => {
          const view = views.get(row.id)
          const found = standings.get(row.id)
          const run = found?.run
          const state = run ? workflowRowState(row, run) : providerRowState(row)
          return {
            id: JSON.stringify([
              props.sessionId ?? '',
              row.kind,
              view ? childInvocationKey(row.id, view) : row.id
            ]),
            dispatchId: row.id,
            source: props.sessionId ?? '',
            kind: row.kind,
            name: view?.name ?? row.agentType ?? workerDockKindLabel(t, row.kind),
            title:
              view?.description ??
              agentChildRowName(row) ??
              agentChildRowDetailText(row, Date.now(), t),
            model: row.model ?? null,
            state,
            changedAt: view?.settledAt ?? row.firstObservedAt ?? null,
            // First seen dates its first run; a resumed one has run for less than that.
            startedAt: (view?.invocation.generation ?? 1) > 1 ? null : row.firstObservedAt || null,
            // A run's own message is its failure only when the run itself failed.
            reason: (run ? run.state === 'failed' : state === 'failed' || state === 'unexpected')
              ? run && view?.lastMessage
                ? workflowRunReason(view.lastMessage)
                : (view?.lastMessage ?? null)
              : null,
            ...(run ? { workflow: run } : {}),
            ...agentLine(row, view, t),
            ...(found?.ended ? { ended: true, seen: found.finished?.seen } : {}),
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
  }, [
    groups,
    props.childViews,
    props.childRowContext,
    props.lastSendAt,
    props.sessionId,
    props.supportsTaskStop,
    t
  ])
  const foregroundRows = useMemo(
    () =>
      (props.foregroundCommands ?? []).map((command): WorkerDockRowView => ({
        id: command.id,
        dispatchId: command.id,
        source: props.sessionId ?? '',
        kind: 'command',
        foreground: true,
        name: workerDockKindLabel(t, 'command'),
        title: command.title,
        ...(command.titleIsCommand ? {} : { proseTitle: true as const }),
        model: null,
        state: 'running',
        changedAt: command.startedAt,
        startedAt: command.startedAt,
        reason: null,
        settlement: null,
        resultId: null,
        // The composer's Stop ends the turn, and with it this command.
        stoppable: false,
        ownerActionsAvailable: true
      })),
    [props.foregroundCommands, props.sessionId, t]
  )
  const ownRows = useMemo(
    () => [...providerRows, ...foregroundRows],
    [providerRows, foregroundRows]
  )
  const rows = useMemo(
    () => new Map([...(props.workerRows ?? []), ...ownRows.map((row) => [row.id, row] as const)]),
    [props.workerRows, ownRows]
  )
  const identities = useMemo(
    () => [...(props.workerIdentities ?? []), ...ownRows].sort(compareWorkerDockEntries),
    [props.workerIdentities, ownRows]
  )
  const heldTitle =
    heldStop &&
    ((heldStop.view.description ?? agentChildRowName(heldStop.row)) ||
      (heldStop.view.name ?? heldStop.row.agentType ?? workerDockKindLabel(t, heldStop.row.kind)))
  return (
    <WorkerDockRoster
      rows={rows}
      identities={identities}
      countIdentities={countIdentities}
      holdingStructure={holdingStructure}
      heldStop={heldStop?.run}
      heldTitle={heldTitle}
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
      expandedDetail={liveProps.expandedWorkerDetail}
      pending={
        new Set([
          ...props.stoppingTaskIds,
          ...[...rows.values()]
            .filter((row) => row.providerId && props.stoppingTaskIds.has(row.providerId))
            .map((row) => row.id)
        ])
      }
      onOpen={(row, opener, agentId) => {
        if (row.foreground) {
          return
        }
        if (agentId !== undefined) {
          props.onShowWorkflowAgent?.(agentId)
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
        if (row.kind === 'worker' || action === 'clear') {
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
