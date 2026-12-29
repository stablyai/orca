import { launchRouting } from '#shared/orchestration/workers/worker-settings'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import {
  formatAgentFieldsText,
  renderOrchestrationArgv,
  type OrchestrationAgentView
} from '../agent-view'
import { createdWorktreeField, formatLinkedItem } from './worker-output'
import type {
  WorkerFollowUpReceipt,
  WorkerStartReceipt
} from '#shared/orchestration/workers/orchestration-worker-start-result'

export type WorkerStartAgentReceipt = WorkerStartReceipt & { keptOpen?: true }

// A hook-capable agent that has not shown its turn yet is usually slow, not dead; a resend duplicates the task.
export function isUnobservedTurnStart(value: WorkerStartAgentReceipt): boolean {
  return (
    value.state === 'outcome_unknown' &&
    (value.turnStart === 'unobserved' || value.stage === 'turn_start_unobserved')
  )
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
  requestedAgent?: string
  model?: string
  effort?: string
  routingReason?: string
  mode?: string
  modeDetail?: string
  terminal?: string
  workspace?: string
  baseRef?: string
  failedStage?: string
  lastError?: string | null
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
      const routing = launchRouting(value.launch)
      const fellBack = value.mode?.mode !== undefined && value.mode.mode !== value.mode.preferred
      const residual = (value.residualResources ?? []).map(describeEffect)
      const unobserved = isUnobservedTurnStart(value)
      const safeAgent = (label: string | null | undefined): string | undefined =>
        label ? toSafeDisplayLine(stripAnsiEscapeSequences(label)) || undefined : undefined
      return {
        dispatchId: value.dispatchId,
        taskId: value.taskId,
        runId: value.runId ?? value.run?.id,
        runCreated: value.run?.created ? true : undefined,
        state: value.state,
        // When effective is present it is authoritative; fall back to requested only while pending (effective === null).
        agent: effective ? safeAgent(effective.agent) : safeAgent(requested?.agent),
        requestedAgent: routing?.requestedAgent,
        model: effective ? (effective.model ?? undefined) : (requested?.model ?? undefined),
        effort: effective ? (effective.effort ?? undefined) : (requested?.effort ?? undefined),
        routingReason: routing?.reason,
        mode: value.mode?.mode,
        modeDetail: fellBack ? value.mode?.detail : undefined,
        // Derived from effects so older runtimes show the handle a reuse needs.
        terminal: findEffectId(value.effects, 'terminal', 'agent'),
        workspace: findEffectId(value.effects, 'worktree'),
        baseRef: createdWorktreeField(value.effects, 'baseRef'),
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
        next: unobserved
          ? `Task typed in but the worker hasn't been seen starting; don't resend or abandon it. End your turn; Orca wakes you when it reports. If nothing arrives, run ${renderOrchestrationArgv(['orca', 'orchestration', 'worker-show', '--dispatch', value.dispatchId])}.`
          : value.recovery
            ? value.recovery
            : value.next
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
                message: "task typed in; the worker may still be starting. Don't resend."
              }
            : {
                code: value.state === 'outcome_unknown' ? 'start_outcome_unknown' : 'start_failed',
                message: `${value.failedStage ?? 'start'}: ${value.lastError ?? value.state}`
              }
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
