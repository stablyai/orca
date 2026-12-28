import type { RpcContext } from '../../../../core'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { resolveRunScope } from '../../runs/run-scope'
import { describeSource } from './worker-move-plan'

/**
 * A move typed from the CLI is the coordinator's: `from` must be attested as the caller and bound
 * to the Run of the worker's Task. Checked before anything is sealed or queued, since a queued move
 * runs later without this request's evidence.
 */
export function requireMoveCallerCoordinates(
  ctx: Pick<
    RpcContext,
    | 'runtime'
    | 'orchestrationCompatibilityEvidence'
    | 'orchestrationCaller'
    | 'legacyCoordinatorRunId'
  >,
  dispatchId: string,
  from: string | undefined
): void {
  const { taskId } = describeSource(ctx.runtime, dispatchId)
  const runId = ctx.runtime.parts.orchestration.getOrchestrationDb().tasks.getTask(taskId)?.run_id
  if (!runId) {
    throw new OrchestrationError('task_not_found', `Task ${taskId} was not found.`)
  }
  const run = resolveRunScope(ctx.runtime, {
    runId,
    callerTerminalHandle: from,
    requireCurrentConsumer: true,
    legacyCoordinatorRunId: ctx.legacyCoordinatorRunId,
    callerEvidence: ctx.orchestrationCompatibilityEvidence,
    callerSession: ctx.orchestrationCaller
  })
  if (run.id !== runId) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Only the coordinator of Run ${runId} moves Dispatch ${dispatchId}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
