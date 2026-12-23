import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import {
  formatAgentFieldsText,
  renderOrchestrationArgv,
  type OrchestrationAgentView
} from '../agent-view'
import { formatLinkedItem, type WorkerStartReceipt } from './worker-output'

type LaunchChoice = {
  agent?: string | null
  model?: string | null
  effort?: string | null
}

export type WorkerStartAgentReceipt = WorkerStartReceipt & {
  runId?: string
  readyBy?: string
  blockedReason?: string
  screen?: string
  mode?: { mode?: string; preferred?: string; detail: string }
  launch?: { requested?: LaunchChoice; effective?: LaunchChoice }
  recovery?: string
  stage?: string
  turnStart?: string
  next?: string
  keptOpen?: true
  /** Whether to keep it open when the caller asked nothing; older hosts send none. */
  keepOpenByDefault?: boolean
  /** `--for`: whether the worker was linked to that question, and why not. */
  forQuestion?: { question: string; linked: boolean; why?: string }
  /** Started without `--for` by a caller holding an unanswered question. */
  openQuestion?: string
  /** Terminals in use on the worker's computer, sent only near its cap. */
  terminals?: string
}

const TASK_HELD_STAGE = 'task_held'

// A hook-capable agent that has not shown its turn yet is usually slow, not dead; a resend duplicates the task.
export function isUnobservedTurnStart(value: WorkerStartAgentReceipt): boolean {
  return (
    value.state === 'outcome_unknown' &&
    (value.turnStart === 'unobserved' ||
      value.stage === 'turn_start_unobserved' ||
      value.stage === TASK_HELD_STAGE)
  )
}

function unobservedTurnStartText(value: WorkerStartAgentReceipt): {
  next: string
  warning: string
} {
  // The chat's paused queue holds the task: nothing runs it until the queue resumes.
  if (value.stage === TASK_HELD_STAGE) {
    return {
      next: `${value.lastError} Don't resend it; Orca wakes you when the worker reports.`,
      warning: "task held in the chat's queue; it has not started. Don't resend."
    }
  }
  return {
    next: `Task typed in but the worker hasn't been seen starting; don't resend or abandon it. End your turn; Orca wakes you when it reports. If nothing arrives, run ${renderOrchestrationArgv(['orca', 'orchestration', 'worker-show', '--dispatch', value.dispatchId])}.`,
    warning: "task typed in; the worker may still be starting. Don't resend."
  }
}

/** Its agent wasn't ready at the budget; Orca still waits on it and types the task in once it is. */
export function isAwaitingAgent(value: Pick<WorkerStartAgentReceipt, 'state'>): boolean {
  return value.state === 'starting'
}

/** A start whose worker is or may be live: a non-zero exit would read as a failure to retry. */
export function isLiveWorkerStart(value: WorkerStartAgentReceipt): boolean {
  return value.state === 'ready' || isUnobservedTurnStart(value) || isAwaitingAgent(value)
}

type WorkerStartFields = {
  dispatchId: string
  taskId: string
  runId?: string
  runCreated?: true
  state: string
  agent?: string
  model?: string
  effort?: string
  mode?: string
  modeDetail?: string
  terminal?: string
  workspace?: string
  failedStage?: string
  lastError?: string
  warning?: string
  residualResources?: string[]
  nextCommands?: string[]
  keptOpen?: true
  linkedItem?: WorkerStartReceipt['linkedItem']
  questionNotLinked?: string
  reminder?: string
  terminals?: string
  next?: string
}

export const WORKER_START_VIEW: OrchestrationAgentView<WorkerStartAgentReceipt, WorkerStartFields> =
  {
    fields: (value) => {
      const effective = value.launch?.effective
      const requested = value.launch?.requested
      const fellBack = value.mode?.mode !== undefined && value.mode.mode !== value.mode.preferred
      const residual = (value.residualResources ?? []).map(describeEffect)
      const unobserved = isUnobservedTurnStart(value)
      return {
        dispatchId: value.dispatchId,
        taskId: value.taskId,
        runId: value.runId ?? value.run?.id,
        runCreated: value.run?.created ? true : undefined,
        state: value.state,
        agent: effective?.agent ?? requested?.agent ?? undefined,
        // Null unless requested or chosen by a fallback.
        model: effective?.model ?? requested?.model ?? undefined,
        effort: effective?.effort ?? requested?.effort ?? undefined,
        mode: value.mode?.mode,
        modeDetail: fellBack ? value.mode?.detail : undefined,
        // Derived from effects so older runtimes show the handle a reuse needs.
        terminal: findEffectId(value.effects, 'terminal', 'agent'),
        workspace: findEffectId(value.effects, 'worktree'),
        failedStage: value.failedStage,
        lastError: unobserved ? undefined : value.lastError,
        warning: value.warning
          ? toSafeDisplayLine(stripAnsiEscapeSequences(value.warning)) || undefined
          : undefined,
        // Its terminal is the live worker, and abandon or a screen read would invite a retry.
        residualResources:
          value.state !== 'ready' && !unobserved && residual.length ? residual : undefined,
        nextCommands: value.state === 'ready' || unobserved ? undefined : value.nextCommands,
        keptOpen: value.keptOpen,
        linkedItem: value.linkedItem,
        readyBy: value.readyBy,
        blockedReason: value.blockedReason,
        screen: value.screen,
        questionNotLinked:
          value.forQuestion && !value.forQuestion.linked
            ? `${value.forQuestion.question}: ${value.forQuestion.why ?? 'not linked'}`
            : undefined,
        reminder: value.openQuestion,
        terminals: value.terminals,
        next: unobserved ? unobservedTurnStartText(value).next : (value.recovery ?? value.next)
      }
    },
    text: ({ linkedItem, ...fields }) =>
      linkedItem
        ? `${formatLinkedItem(linkedItem)}\n${formatAgentFieldsText(fields)}`
        : formatAgentFieldsText(fields),
    failure: (value) =>
      value.state === 'ready'
        ? undefined
        : isAwaitingAgent(value)
          ? {
              level: 'warning',
              exitCode: 0,
              code: 'agent_not_ready',
              message: `worker ${value.dispatchId} is live; its agent isn't ready yet. Don't start this task again.`
            }
          : isUnobservedTurnStart(value)
            ? {
                // The worker is likely starting; a non-zero exit reads as a failure to retry.
                level: 'warning',
                exitCode: 0,
                code: 'turn_start_unobserved',
                message: unobservedTurnStartText(value).warning
              }
            : {
                code: value.state === 'outcome_unknown' ? 'start_outcome_unknown' : 'start_failed',
                message: `${value.failedStage ?? 'start'}: ${value.lastError ?? value.state}`
              }
  }

/** A send a finished worker took as its next Task: worker-start's receipt plus where it went. */
export type WorkerFollowUpReceipt = WorkerStartAgentReceipt & {
  delivery: 'follow_up' | 'reopened' | 'started_fresh'
  followUpOf: string
}

type WorkerFollowUpFields = Omit<WorkerStartFields, 'mode' | 'modeDetail'> & {
  delivery: WorkerFollowUpReceipt['delivery']
  followUpOf: string
  /** Behind the worker's own finishing turn: it runs when that turn ends. */
  queued?: true
  mode?: string
  modeDetail?: string
}

export const WORKER_FOLLOW_UP_VIEW: OrchestrationAgentView<
  WorkerFollowUpReceipt,
  WorkerFollowUpFields
> = {
  fields: (value) => {
    const { mode, modeDetail, ...start } = WORKER_START_VIEW.fields(value)
    return {
      delivery: value.delivery,
      followUpOf: value.followUpOf,
      ...start,
      queued: value.turnStart === 'queued' ? true : undefined,
      // The launch mode describes a new worker; only a fresh start is one.
      ...(value.delivery === 'started_fresh' ? { mode, modeDetail } : {})
    }
  },
  failure: WORKER_START_VIEW.failure
}

function findEffectId(
  effects: unknown[] | undefined,
  kind: string,
  role?: string
): string | undefined {
  for (const effect of effects ?? []) {
    if (
      typeof effect === 'object' &&
      effect !== null &&
      'kind' in effect &&
      effect.kind === kind &&
      (role === undefined || ('role' in effect && effect.role === role)) &&
      'id' in effect &&
      typeof effect.id === 'string'
    ) {
      return effect.id
    }
  }
  return undefined
}

function describeEffect(effect: unknown): string {
  if (typeof effect !== 'object' || effect === null) {
    return String(effect)
  }
  const kind = 'kind' in effect && typeof effect.kind === 'string' ? effect.kind : 'resource'
  const id = 'id' in effect && typeof effect.id === 'string' ? effect.id : undefined
  return id ? `${kind} ${id}` : kind
}
