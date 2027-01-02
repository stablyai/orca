import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { stopHelperAfterStart } from './worker-stop'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { z } from 'zod'
import { notShared, type RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { startFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-start'
import { startLocalWorker } from './start/local-worker-start'
import type { WorkerFollowUp } from './follow-up/worker-follow-up-placement'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import { withWorkerStartNext } from '../receipt-next'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import type { RemoteDispatchRow } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import {
  assertHelperStartScope,
  assertPeerWorkerPlacement,
  resolveWorkerStartRun,
  qualifyLiveWorkerFollowUp
} from './start/admission/worker-start-authority'
import { parseTaskDeps } from './start/admission/task-deps-argument'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartReadinessTimeoutMs
} from '../../../../../../shared/orchestration/orchestration-timing-budgets'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../../shared/orchestration/orchestration-task-display'
import { assertWorkerStartTaskSpecWithinPromptBudget } from './start/admission/worker-start-prompt-budget'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as SESSION_CODES } from '../../../../../../shared/orchestration/orchestration-session-caller-codes'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { startedWorkIsFor } from '../../../../../bots/turns/bot-read-for'
import { resolveDispatchCreator } from '../runs/dispatch-creator'
import { checkedWorkerOrigin, withCheckedWorkerOrigin } from '../../bots/items/worker-origin'
import { decideStartMode, noteTerminalFallbackOnItem } from './start/worker-chat-lineage'
import { withKeepOpenDefault } from './start/worker-keep-open-default'
import { withBotWorkerLaunchDefaults } from './start/worker-bot-launch-defaults'
import { withRetryWorkerLaunchDefaults } from './start/worker-retry-launch-defaults'
import type { WorkerStartInput } from './start/worker-start-input'
import { withTerminalUsage } from './start/worker-start-terminal-usage'
import { snapshotCoordinatorChatPermission } from './start/worker-chat-permission'
import { prepareCodeWorkTip } from './start/worker-code-work-tip'
import { handoffOfWorkerStart } from './start/worker-handoff-link'
import { prepareWorkerQuestionLink } from './start/worker-question-link'

type WorkerStartContext = Pick<RpcContext, 'runtime' | 'orchestrationMutation' | 'callerScope'> &
  Pick<RpcContext, 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'>

export const ORCHESTRATION_WORKER_START_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerStart',
    access: {
      kind: 'writes',
      caller: 'from',
      server: 'on',
      targets: {
        task: 'task',
        parent: 'task',
        deps: 'task',
        run: 'run',
        retryOf: 'dispatch',
        terminal: 'worker',
        adoptTaskId: 'task'
      }
    },
    requires: ['accounts'],
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkerStartParams,
    handler: async (params, ctx) => (await prepareCodeWorkTip(ctx))(await startWorker(params, ctx))
  })
]

/** worker-start, and a follow-up sent to a finished worker, which is worker-start run for the sender. */
export async function startWorker(
  startParams: z.infer<typeof WorkerStartParams>,
  ctx: WorkerStartContext,
  startFollowUp?: WorkerFollowUp
): Promise<WorkerStartReceipt> {
  const { runtime, orchestrationMutation, orchestrationCaller } = ctx
  if (startParams.origin !== undefined && startParams.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
  // A permission switch during preflight must not change the choice this start inherits.
  const parentPermission =
    startParams.on || startParams.terminal
      ? undefined
      : snapshotCoordinatorChatPermission(orchestrationCaller)
  // Waiting mail goes on with the worker for whom it worked, not for whom the coordinator's chat is now.
  const startedFor = startFollowUp?.takesMailOf
    ? runtime.parts.orchestration
        .getOrchestrationDb()
        .dispatchBriefs.workersActedFor(startFollowUp.takesMailOf, startFollowUp.of)
    : await startedWorkIsFor(runtime, sessionCallerOf(orchestrationCaller)?.sessionId, true)
  const checked =
    startParams.origin !== undefined
      ? await checkedWorkerOrigin(startParams.origin, ctx, startFollowUp?.of)
      : undefined
  const prepared = await prepareWorkerStart(
    withCheckedWorkerOrigin(startParams, checked),
    ctx,
    startFollowUp
  )
  const { params, followUp, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    prepared
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { linkedParams, withLink } = prepareWorkerQuestionLink(
    db,
    params,
    coordinator,
    followUp?.of
  )
  const handoffMessageId =
    followUp || params.retryOf
      ? undefined
      : await handoffOfWorkerStart(runtime, db, sessionCallerOf(orchestrationCaller)?.sessionId, {
          item: checked?.itemHandoff,
          named: startParams.origin !== undefined || startParams.forQuestion !== undefined
        })
  const { mode, chatLineage } = decideStartMode(runtime, db, params, orchestrationCaller, followUp)
  if (params.on) {
    // Remote workers are terminal-only; carry the mode receipt to explain structured-preference fallback.
    const receipt = await startFederatedWorker({
      params: linkedParams,
      runtime,
      db,
      bindRunId: () => bindRun().run.id,
      task: existingTask,
      taskDeps,
      orchestrationMutation,
      callerSession: orchestrationCaller,
      callerScope: ctx.callerScope,
      startedFor,
      handoffMessageId
    })
    await stopHelperAfterStart(runtime, receipt, orchestrationMutation)
    const placed = receipt && typeof receipt === 'object' ? { ...receipt, mode } : receipt
    return withLink(withRun(withKeepOpenDefault(runtime, params.worktree, placed)))
  }
  const receipt = await startLocalWorker({
    params: {
      ...linkedParams,
      timeoutMs: resolveWorkerStartReadinessTimeoutMs(params.timeoutMs)
    },
    runtime,
    db,
    bindRun: () => bindRun().run,
    taskDeps,
    coordinator,
    callerSession: orchestrationCaller,
    callerScope: ctx.callerScope,
    startedFor,
    existingTask,
    orchestrationMutation,
    mode,
    parentPermission,
    chatLineage,
    helperCreator,
    itemWaitEvent: checked?.itemWaitEvent,
    handoffMessageId,
    followUp
  })
  await stopHelperAfterStart(runtime, receipt, orchestrationMutation)
  const note = { itemUid: checked?.itemUid, chatLineage, terminal: params.terminal }
  void noteTerminalFallbackOnItem(runtime, note, receipt).catch(warnItemNote)
  const next = withKeepOpenDefault(runtime, params.worktree, withWorkerStartNext(receipt))
  const started = withPeerRetryTaskSpec(
    withTerminalUsage(runtime.parts.records, withLink(withRun(next))),
    orchestrationCaller,
    existingTask
  )
  return checked && started && typeof started === 'object'
    ? { ...started, linkedItem: checked.linkedItem }
    : started
}

/** What every start checks and binds before it is placed, here or on a paired server. */
export async function prepareWorkerStart(
  params: WorkerStartInput,
  {
    runtime,
    orchestrationCompatibilityEvidence,
    orchestrationCaller
  }: Omit<WorkerStartContext, 'orchestrationMutation'>,
  followUp?: WorkerFollowUp,
  options?: { allowRemoteTaskRetry?: boolean }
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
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
  const { bindRun, helperCreator } = qualified
    ? { bindRun: () => ({ run: qualified.run, created: false }), helperCreator: qualified.creator }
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
  const withRun = <T>(receipt: T): T => {
    if (!receipt || typeof receipt !== 'object') {
      return receipt
    }
    const { run, created } = bindRun()
    return {
      ...receipt,
      run: { id: run.id, objective: run.objective, created }
    } satisfies AddedReplyField<WorkerStartReceipt, 'run'>
  }
  const existingTask = params.task ? db.tasks.getTask(params.task) : undefined
  const allowRemoteTaskRetry = options?.allowRemoteTaskRetry === true
  const taskRunId = assertStartTaskPrecheck(
    params,
    existingTask,
    allowRemoteTaskRetry,
    () => bindRun().run.id
  )
  if (helperCreator && !followUp) {
    assertHelperStartScope(db, helperCreator, {
      task: existingTask,
      params
    })
  }
  if (existingTask) {
    await assertWorkerStartTaskSpecWithinPromptBudget(existingTask.spec)
  }
  let remoteTaskRetry: RemoteDispatchRow | undefined
  if (followUp) {
    const placement = await followUp.place(() => {
      if (
        helperCreator &&
        db.dispatchDepth.resolveCreatorDispatchId(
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
      assertReusable,
      earlierWork,
      ...launchPlacement
    } = placement
    const spec = [params.spec, delivery === 'started_fresh' ? earlierWork : undefined]
      .filter(Boolean)
      .join('\n\n')
    params = { ...params, worktree: `id:${worktreeId}`, ...launchPlacement, spec }
    followUp = { ...followUp, reopen, reopensTerminal, retainedChat, assertReusable, earlierWork }
    await assertWorkerStartTaskSpecWithinPromptBudget(spec)
  } else {
    const remoteCapture =
      !existingTask && allowRemoteTaskRetry && taskRunId
        ? {
            runId: taskRunId,
            onMatched: (prior: RemoteDispatchRow) => {
              remoteTaskRetry = prior
            }
          }
        : undefined
    params = await withRetryWorkerLaunchDefaults(
      runtime,
      db,
      existingTask?.id ?? params.task,
      params,
      remoteCapture
    )
    assertAuthorizedRemoteTaskRetry(params.task, existingTask, remoteTaskRetry, taskRunId)
    if (params.worktree === undefined && params.retryOf) {
      assertPeerWorkerPlacement(orchestrationCaller, followUp, params, 'current')
    }
  }
  return {
    params: followUp ? params : withBotWorkerLaunchDefaults(runtime, orchestrationCaller, params),
    followUp,
    coordinator,
    bindRun,
    helperCreator,
    taskDeps,
    existingTask,
    remoteTaskRetry,
    withRun
  }
}

function assertStartTaskPrecheck(
  params: Pick<WorkerStartInput, 'task' | 'retryOf'>,
  existingTask: { run_id: string } | undefined,
  allowRemoteTaskRetry: boolean,
  getRunId: () => string
): string | undefined {
  if (!params.task) {
    return undefined
  }
  // --task excludes --spec, so this never creates a Run.
  const runId = getRunId()
  if (existingTask) {
    if (existingTask.run_id !== runId) {
      throw new OrchestrationError(
        'task_not_found',
        `Task ${params.task} was not found in Run ${runId}.`
      )
    }
    return runId
  }
  if (!allowRemoteTaskRetry || !params.retryOf) {
    throw new OrchestrationError(
      'task_not_found',
      `Task ${params.task} was not found in Run ${runId}.`
    )
  }
  return runId
}

function assertAuthorizedRemoteTaskRetry(
  taskId: string | undefined,
  existingTask: unknown,
  remoteTaskRetry: RemoteDispatchRow | undefined,
  runId: string | undefined
): void {
  if (taskId && !existingTask && !remoteTaskRetry) {
    throw new OrchestrationError('task_not_found', `Task ${taskId} was not found in Run ${runId}.`)
  }
}

function withPeerRetryTaskSpec(
  started: WorkerStartReceipt,
  caller: WorkerStartContext['orchestrationCaller'],
  existingTask: { spec: string } | undefined
): WorkerStartReceipt {
  return caller?.kind === 'peer' && existingTask && started && typeof started === 'object'
    ? { ...started, taskSpec: existingTask.spec }
    : started
}

function warnItemNote(error: unknown): void {
  console.warn('[orchestration] item fallback note failed', error)
}
