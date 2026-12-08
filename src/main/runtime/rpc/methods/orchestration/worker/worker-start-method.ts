import { stopHelperAfterStart } from './worker-stop'
import type { z } from 'zod'
import { notShared } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { startFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-start'
import { startLocalWorker } from './start/local-worker-start'
import type { WorkerFollowUp } from './follow-up/worker-follow-up-placement'
import { withWorkerStartNext } from '../receipt-next'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { resolveWorkerStartReadinessTimeoutMs } from '../../../../../../shared/orchestration/orchestration-timing-budgets'
import { decideStartMode, noteTerminalFallbackOnItem } from './start/worker-chat-lineage'
import { withKeepOpenDefault } from './start/worker-keep-open-default'
import { withTerminalUsage } from './start/worker-start-terminal-usage'
import {
  receivingSidePermission,
  snapshotCoordinatorChatPermission
} from './start/worker-chat-permission'
import { prepareWorkerQuestionLink } from './start/worker-question-link'
import {
  assertValidOriginAndHost,
  prepareWorkerStart,
  resolveCheckedStartParams,
  type WorkerStartContext
} from './start/worker-start-prepare'

export { prepareWorkerStart, type WorkerStartContext }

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
    params: WorkerStartParams,
    handler: async (params, ctx) => startWorker(params, ctx)
  })
]

/** worker-start, and a follow-up sent to a finished worker, which is worker-start run for the sender. */
export async function startWorker(
  startParams: z.infer<typeof WorkerStartParams>,
  ctx: WorkerStartContext,
  startFollowUp?: WorkerFollowUp
): Promise<unknown> {
  const { runtime, orchestrationMutation, orchestrationCaller } = ctx
  assertValidOriginAndHost(startParams)
  // A permission switch during preflight must not change the choice this start inherits.
  const parentPermission =
    startParams.on || startParams.terminal
      ? undefined
      : await snapshotCoordinatorChatPermission(orchestrationCaller, runtime, startParams)
  const { checked, params: checkedParams } = await resolveCheckedStartParams(
    startParams,
    ctx,
    startFollowUp
  )
  const prepared = await prepareWorkerStart(checkedParams, ctx, startFollowUp)
  const { params, followUp, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    prepared
  const db = runtime.getOrchestrationDb()
  const { linkedParams, withLink } = prepareWorkerQuestionLink(
    db,
    params,
    coordinator,
    followUp?.of
  )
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
      callerScope: ctx.callerScope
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
    existingTask,
    orchestrationMutation,
    mode,
    parentPermission: receivingSidePermission(orchestrationCaller, chatLineage, parentPermission),
    chatLineage,
    helperCreator,
    followUp,
    callerWorktreeIdOverride: ctx.chartRunLaunch?.callerWorktreeId
  })
  await stopHelperAfterStart(runtime, receipt, orchestrationMutation)
  const note = { itemUid: checked?.itemUid, chatLineage, terminal: params.terminal }
  void noteTerminalFallbackOnItem(runtime, note, receipt).catch(warnItemNote)
  const next = withKeepOpenDefault(runtime, params.worktree, withWorkerStartNext(receipt))
  const started = withTerminalUsage(runtime, withLink(withRun(next)))
  return checked && started && typeof started === 'object'
    ? { ...started, linkedItem: checked.linkedItem }
    : started
}

function warnItemNote(error: unknown): void {
  console.warn('[orchestration] item fallback note failed', error)
}
