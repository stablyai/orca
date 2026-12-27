import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
  AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-child-views-capability'
import { AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-finished-runs-capability'
import {
  trimAgentChildWorkWorkflowAgents,
  withoutAgentChildWorkWorkflows
} from '../../../../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { WORKFLOW_RUN_PHASE_AGENT_LIMIT } from '../../../../../../shared/agent-status/presentation/workflow-run-view'
import type { RpcContext } from '../../../core'

type BackgroundTaskReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function supportsReadOnlyTasks(ctx: BackgroundTaskReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY) === true
  )
}

function honoursRowStop(ctx: BackgroundTaskReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY) === true
  )
}

function readsChildViews(ctx: BackgroundTaskReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY) === true
  )
}

function readsFinishedRuns(ctx: BackgroundTaskReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY) ===
      true
  )
}

/** One capability covers run trees and ended runs. A reader without it gets neither: it has no use
 *  for a tree, and would take what is left of an ended-only roster for running work. */
function withoutRunData(
  state: AgentSessionBackgroundTaskState
): AgentSessionBackgroundTaskState | null {
  const { finishedRuns, lastSendAt: _lastSendAt, ...rest } = state
  const children = rest.children && withoutAgentChildWorkWorkflows(rest.children)
  const plain = children === rest.children ? rest : { ...rest, children }
  if (!finishedRuns) {
    return plain.children === state.children ? state : plain
  }
  return plain.children?.length || plain.tasks?.length || plain.incomplete || plain.workerDock
    ? plain
    : null
}

/** Older readers interpret every roster as running work; withhold unreadable child views until legacy shapes retire (structured-agent-session-child-work-legacy).
 *  Exact-command availability names child views, so it goes with them. */
function withoutChildViews(
  state: AgentSessionBackgroundTaskState
): AgentSessionBackgroundTaskState {
  const { children: _children, commandDetailsAvailable: _available, ...legacy } = state
  return legacy
}

/** Phones never read exact commands, even when they read child views. */
function withoutCommandDetails(
  state: AgentSessionBackgroundTaskState
): AgentSessionBackgroundTaskState {
  if (state.commandDetailsAvailable === undefined) {
    return state
  }
  const { commandDetailsAvailable: _available, ...rest } = state
  return rest
}

/** A phone's sheet lists a few agents per phase, so it is sent only those and every failure. */
function forPhone(state: AgentSessionBackgroundTaskState): AgentSessionBackgroundTaskState {
  const rest = withoutCommandDetails(state)
  const fit = (views: AgentChildWorkView[]) =>
    trimAgentChildWorkWorkflowAgents(views, { perPhase: WORKFLOW_RUN_PHASE_AGENT_LIMIT })
  const children = rest.children && fit(rest.children)
  const finishedRuns = rest.finishedRuns && fit(rest.finishedRuns)
  return children === rest.children && finishedRuns === rest.finishedRuns
    ? rest
    : {
        ...rest,
        ...(children ? { children } : {}),
        ...(finishedRuns ? { finishedRuns } : {})
      }
}

function readsCommandDetails(ctx: BackgroundTaskReader): boolean {
  return ctx.clientKind !== 'mobile' && readsChildViews(ctx)
}

/** The early per-subscriber audience projection: before fitting, fingerprint and comparison, so a
 *  change to availability alone never reaches a phone or legacy reader. */
export function backgroundTaskSubscriberProjection(
  ctx: BackgroundTaskReader
):
  | ((state: AgentSessionBackgroundTaskState | null) => AgentSessionBackgroundTaskState | null)
  | undefined {
  return readsCommandDetails(ctx) && readsFinishedRuns(ctx)
    ? undefined
    : (state) => {
        const runs = state && !readsFinishedRuns(ctx) ? withoutRunData(state) : state
        if (!runs || readsCommandDetails(ctx)) {
          return runs
        }
        return ctx.clientKind === 'mobile' ? forPhone(runs) : withoutCommandDetails(runs)
      }
}

/** Older readers draw stop on every row; with targeted-stop support, hide unstoppable rows or they get dead buttons.
 * Without targeted stop there are no buttons to withhold. Empty projected states retain the pre-feature no-strip view. */
function withoutUnstoppableRows(
  state: AgentSessionBackgroundTaskState
): AgentSessionBackgroundTaskState | null {
  if (!state.supportsTaskStop || !state.tasks?.some((task) => task.stoppable === false)) {
    return state
  }
  const tasks = state.tasks.filter((task) => task.stoppable !== false)
  return tasks.length > 0 ? { ...state, tasks } : null
}

function projectState(
  state: AgentSessionBackgroundTaskState | null | undefined,
  ctx: BackgroundTaskReader
): AgentSessionBackgroundTaskState | null | undefined {
  const runs = state && !readsFinishedRuns(ctx) ? withoutRunData(state) : state
  const views = !runs
    ? runs
    : !readsChildViews(ctx)
      ? withoutChildViews(runs)
      : ctx.clientKind === 'mobile'
        ? forPhone(runs)
        : runs
  const rows = !views || honoursRowStop(ctx) ? views : withoutUnstoppableRows(views)
  // Legacy readers always offer a stop; retain their pre-producer empty strip.
  return rows?.supportsStopAll === false && !rows.supportsTaskStop && !supportsReadOnlyTasks(ctx)
    ? null
    : rows
}

export function projectBackgroundTaskHistory(
  result: AgentSessionHistoryResult,
  ctx: BackgroundTaskReader
): AgentSessionHistoryResult {
  const state = projectState(result.page.backgroundTasks, ctx)
  return state === result.page.backgroundTasks
    ? result
    : { ...result, page: { ...result.page, backgroundTasks: state } }
}

export function projectBackgroundTaskEvent(
  event: AgentSessionSubscribeEvent,
  ctx: BackgroundTaskReader
): AgentSessionSubscribeEvent {
  if (!('backgroundTasks' in event)) {
    return event
  }
  const state = projectState(event.backgroundTasks, ctx)
  return state === event.backgroundTasks ? event : { ...event, backgroundTasks: state }
}
