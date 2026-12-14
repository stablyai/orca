import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../../../shared/orchestration/orchestration-task-display'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as SESSION_CODES } from '../../../../../../../shared/orchestration/orchestration-session-caller-codes'
import { isWorkerStartTimeoutWithinTimerLimit } from '../../../../../../../shared/orchestration/orchestration-timing-budgets'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { checkedWorkerOrigin } from '../../../bots-items-worker-origin'
import { resolveDispatchCreator } from '../../runs/dispatch-creator'
import { resolveOrchestrationCaller } from '../../runs/run-scope'
import type { WorkerFollowUp } from '../follow-up/worker-follow-up-placement'
import { parseTaskDeps } from './admission/task-deps-argument'
import {
  assertHelperStartScope,
  assertPeerWorkerPlacement,
  qualifyLiveWorkerFollowUp,
  resolveWorkerStartRun
} from './admission/worker-start-authority'
import { assertWorkerStartTaskSpecWithinPromptBudget } from './admission/worker-start-prompt-budget'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'
import type { ChartRunWorkerLaunch, WorkerStartInput } from './worker-start-input'

export type WorkerStartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationMutation' | 'callerScope'
> &
  Pick<RpcContext, 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'> & {
    chartRunLaunch?: ChartRunWorkerLaunch
  }

export function assertValidOriginAndHost(startParams: z.infer<typeof WorkerStartParams>): void {
  if (startParams.origin !== undefined && startParams.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
}

export async function resolveCheckedStartParams(
  startParams: z.infer<typeof WorkerStartParams>,
  ctx: WorkerStartContext,
  startFollowUp?: WorkerFollowUp
) {
  assertValidOriginAndHost(startParams)
  const checked =
    startParams.origin !== undefined
      ? await checkedWorkerOrigin(startParams.origin, ctx, startFollowUp?.of)
      : undefined
  return {
    checked,
    params: checked ? { ...startParams, origin: checked.origin } : startParams
  }
}

/** What every start checks and binds before it is placed, here or on a paired server. */
export async function prepareWorkerStart(
  params: WorkerStartInput,
  {
    runtime,
    orchestrationCompatibilityEvidence,
    orchestrationCaller,
    chartRunLaunch
  }: Omit<WorkerStartContext, 'orchestrationMutation'>,
  followUp?: WorkerFollowUp
) {
  if (!isWorkerStartTimeoutWithinTimerLimit(params.timeoutMs)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--timeout-ms is too large for worker-start transport grace; the derived timeout must fit within the timer limit.'
    )
  }
  if (params.on && params.terminal?.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    // Refused here, before any remote call: an Orca session ID names a chat only on its own host.
    throw new OrchestrationError(
      SESSION_CODES.hostBoundary,
      `${params.terminal} names a chat by its Orca session ID, which identifies it only on the host that runs it. Run worker-start on that host. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (params.adoptTaskId !== undefined && orchestrationCaller?.kind !== 'peer') {
    throw new OrchestrationError(
      'invalid_argument',
      'Only the paired Orca coordinating a Run names its Task IDs. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const placement = params.worktree ?? 'current'
  if (
    params.crossStoreParent &&
    (orchestrationCaller?.kind !== 'peer' || placement !== 'new-child')
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      "Only the paired Orca coordinating a Run names its own workspace as a new-child's parent. No effects were applied.",
      { effectsApplied: false }
    )
  }
  if (params.botOwner && orchestrationCaller?.kind !== 'peer') {
    throw new OrchestrationError(
      'invalid_argument',
      'Only the paired Orca coordinating a Run stamps its agent owner on a worker workspace. No effects were applied.',
      { effectsApplied: false }
    )
  }
  // A paired Orca's new-child nests under its own workspace, named by the parent it sends.
  // A retry without --worktree may inherit the retried Dispatch's workspace below.
  if (params.worktree !== undefined || !params.retryOf) {
    assertPeerWorkerPlacement(orchestrationCaller, followUp, params, placement)
  }
  const db = runtime.getOrchestrationDb()
  const coordinator = resolveOrchestrationCaller(runtime, {
    callerTerminalHandle: params.from,
    callerEvidence: orchestrationCompatibilityEvidence,
    callerSession: orchestrationCaller
  })
  if (params.spec) {
    // Before the Run resolves, so a refused spec cannot leave a new Run bound.
    await assertWorkerStartTaskSpecWithinPromptBudget(params.spec)
  }
  const taskDeps = parseTaskDeps(params.deps)
  const qualified = followUp
    ? qualifyLiveWorkerFollowUp(
        runtime,
        coordinator,
        params.from,
        orchestrationCaller,
        params.run!,
        followUp
      )
    : undefined
  const { bindRun, helperCreator } = chartRunLaunch
    ? { bindRun: () => ({ run: chartRunLaunch.run, created: false }), helperCreator: undefined }
    : qualified
      ? {
          bindRun: () => ({ run: qualified.run, created: false }),
          helperCreator: qualified.creator
        }
      : resolveWorkerStartRun(runtime, {
          coordinator,
          from: params.from,
          callerSession: orchestrationCaller,
          runId: params.run,
          // The Run takes the title its first Task gets.
          objective: params.spec
            ? buildOrchestrationTaskDisplayMetadata({
                spec: params.spec,
                taskTitle: params.taskTitle
              }).taskTitle
            : undefined,
          taskReferences: [...(params.parent ? [params.parent] : []), ...(taskDeps ?? [])]
        })
  // Name the Run in every receipt so a reused, stale binding is visible.
  const withRun = (receipt: unknown): unknown => {
    if (!receipt || typeof receipt !== 'object') {
      return receipt
    }
    const { run, created } = bindRun()
    return { ...receipt, run: { id: run.id, objective: run.objective, created } }
  }
  const existingTask = params.task ? db.getTask(params.task) : undefined
  // --task excludes --spec, so this never creates a Run.
  if (params.task && (!existingTask || existingTask.run_id !== bindRun().run.id)) {
    throw new OrchestrationError(
      'task_not_found',
      `Task ${params.task} was not found in Run ${bindRun().run.id}.`
    )
  }
  if (helperCreator && !followUp) {
    assertHelperStartScope(db, helperCreator, {
      task: existingTask,
      params,
      ...(followUp ? { followUp } : {})
    })
  }
  if (existingTask) {
    await assertWorkerStartTaskSpecWithinPromptBudget(existingTask.spec)
  }
  if (followUp) {
    const placement = await followUp.place(() => {
      if (
        helperCreator &&
        db.resolveCreatorDispatchId(
          resolveDispatchCreator(runtime, params.from, orchestrationCaller)
        ) !== helperCreator.id
      ) {
        throw new OrchestrationError(
          'consumer_fenced',
          `Dispatch ${helperCreator.id} is no longer this caller's active work. No effects were applied.`,
          { effectsApplied: false }
        )
      }
    })
    const {
      delivery,
      worktreeId,
      reopen,
      reopensTerminal,
      retainedChat,
      earlierWork,
      ...launchPlacement
    } = placement
    const spec = [params.spec, delivery === 'started_fresh' ? earlierWork : undefined]
      .filter(Boolean)
      .join('\n\n')
    params = { ...params, worktree: `id:${worktreeId}`, ...launchPlacement, spec }
    followUp = { ...followUp, reopen, reopensTerminal, retainedChat, earlierWork }
    await assertWorkerStartTaskSpecWithinPromptBudget(spec)
  } else {
    params = await withRetryWorkerLaunchDefaults(runtime, db, existingTask?.id, params)
    if (params.worktree === undefined && params.retryOf) {
      assertPeerWorkerPlacement(orchestrationCaller, followUp, params, 'current')
    }
  }
  return {
    params,
    followUp,
    coordinator,
    bindRun,
    helperCreator,
    taskDeps,
    existingTask,
    withRun
  }
}
