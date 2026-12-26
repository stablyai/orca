import type { Translate } from '@/i18n/use-translate'
import { subagentMessageText } from '#shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { commandDetailTupleOf } from '#shared/agent-session/background-tasks/agent-session-command-details'
import {
  finishedWorkCounts,
  workflowRunFailureCount,
  workflowRunReason,
  workflowRunView,
  type WorkflowRunView
} from '#shared/agent-status/presentation/workflow-run-view'
import type {
  AgentChildRowContext,
  AgentChildRowModel
} from '#shared/agent-status/presentation/agent-child-row-model'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { structuredRunningChildWork } from '#shared/agent-status/child-work/agent-child-work-listing'
import { backgroundTaskRowStopId } from '#shared/agent-status/presentation/background-tasks/background-task-roster'
import {
  agentChildRowDetailText,
  agentChildRowName
} from '@/lib/agent-status/presentation/agent-child-row-text'
import type { structuredSessionBackgroundTaskGroups } from './background-task-roster'
import { workerDockAgentFacts } from './dock/worker-dock-agent-facts'
import { workerDockKindLabel } from './dock/worker-dock-labels'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import type { SummaryIdentity } from './dock/worker-dock-summary'

type TaskGroup = ReturnType<typeof structuredSessionBackgroundTaskGroups>[number]

/** A provider row's dock state, one projection for its row and the chip's count alike. */
export function providerRowState(row: AgentChildRowModel): WorkerDockRowView['state'] {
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
export function workflowRowState(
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
      return run || ended ? [[row.id, { run, ended, finished }] as const] : []
    })
  )
}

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

/** Projects provider child groups into count identities for the dock pill summary. */
export function buildProviderCountIdentities(
  groups: readonly TaskGroup[],
  childViews: readonly AgentChildWorkView[] | undefined,
  lastSendAt: number | undefined,
  idPrefix = ''
): SummaryIdentity[] {
  const rows = groups.flatMap((group) => group.tasks.flatMap(({ row }) => workerChildren(row)))
  const standings = childStandings(childViews, rows, lastSendAt)
  return rows.map((row) => {
    const found = standings.get(row.id)
    const run = found?.run
    return {
      id: `${idPrefix}${row.kind}:${row.id}`,
      kind: row.kind,
      state: run ? workflowRowState(row, run) : providerRowState(row),
      ended: found?.ended,
      doneAgents: found?.finished?.done,
      ...(run
        ? {
            runFailures: found.finished?.failed ?? workflowRunFailureCount(run),
            runAgents: { done: run.done, total: run.total }
          }
        : {})
    }
  })
}

/** Projects provider child groups into WorkerDockRowView entries for the dock panel. */
export function buildProviderDockRows({
  groups,
  childViews,
  childRowContext,
  lastSendAt,
  sessionId,
  supportsTaskStop,
  t
}: {
  groups: readonly TaskGroup[]
  childViews: readonly AgentChildWorkView[] | undefined
  childRowContext: AgentChildRowContext | undefined
  lastSendAt: number | undefined
  sessionId: string | undefined
  supportsTaskStop: boolean
  t: Translate
}): WorkerDockRowView[] {
  const views = new Map(childViews?.map((view) => [view.id, view]))
  const standings = childStandings(
    childViews,
    groups.flatMap((group) => group.tasks.flatMap(({ row }) => workerChildren(row))),
    lastSendAt,
    childRowContext?.hostClockOffsetMs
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
            sessionId ?? '',
            row.kind,
            view
              ? `${row.id}:${view.invocation.invocationId}:${view.invocation.generation}`
              : row.id
          ]),
          dispatchId: row.id,
          source: sessionId ?? '',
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
          stoppable: backgroundTaskRowStopId(row, supportsTaskStop) !== null,
          providerId: row.providerId,
          ...(view && row.kind === 'command' ? { commandDetail: commandDetailTupleOf(view) } : {}),
          // Stopped through this chat's own session, which a remote chat reaches too; only
          // orchestration workers carry the desktop-local owner gate.
          ownerActionsAvailable: true
        }
      })
  )
}
