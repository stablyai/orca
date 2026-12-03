import type { PipelineStorePort } from '../pipeline-store-port'
import type { PipelineController } from '../pipeline-controller'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { pipelineV2CheckRecovery, isPipelineV2CheckInvocation } from './pipeline-v2-check-recovery'
import { writePipelineV2CheckCommand } from './pipeline-v2-check-write'
import { isWorkflowOperationRun } from '../v3/workflow-operation-plan'
import { dispatchWorkflowOperation } from '../v3/workflow-operation-dispatch'
import { isRetiredWorkflowRun, isWorkflowParallelRun } from '../v3/workflow-native-run-binding'
import { isProjectedParallelStage } from '../v3/pipeline-parallel-authority'
import { isWebFixtureRunId } from '../v3/pipeline-web-fixture-run'

export async function readPipelineV2CheckSource(
  ports: Pick<PipelineV2Ports, 'sourceRevision'>,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation
): Promise<string | null> {
  return invocation.candidateId ? ports.sourceRevision(run.workspace).catch(() => null) : null
}

export async function recoverPipelineV2Check(
  store: PipelineStorePort,
  ports: Pick<PipelineV2Ports, 'sourceRevision'>,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation
): Promise<void> {
  const effect = await store.checkEffectV2(invocation.id)
  const recovery = pipelineV2CheckRecovery(
    run,
    invocation,
    effect,
    await readPipelineV2CheckSource(ports, run, invocation)
  )
  const command: PipelineV2Command =
    recovery.kind === 'unknown'
      ? { kind: 'uncertain', reason: recovery.reason }
      : recovery.kind === 'interrupted'
        ? { kind: 'interrupted', invocationId: invocation.id, reason: recovery.reason }
        : { kind: 'settle', invocationId: invocation.id }
  await writePipelineV2CheckCommand(store, run, invocation, command)
}

export async function restorePipelineV2(
  store: PipelineStorePort,
  ports: Pick<PipelineV2Ports, 'sourceRevision' | 'workflowOperation'>,
  controller: Pick<PipelineController, 'withInvocationLock'>,
  restoreWorkflowParallel?: (run: PipelineV2Run) => Promise<boolean>
): Promise<void> {
  for (const pending of await store.pendingV2()) {
    if (isWebFixtureRunId(pending.id)) {
      continue
    }
    const pendingInvocation = pending.invocations.find(
      (value) => value.id === pending.activeInvocationId
    )
    if (isRetiredWorkflowRun(pending.id)) {
      continue
    }
    const operation = isWorkflowOperationRun(pending)
    if (
      !operation &&
      !(
        restoreWorkflowParallel &&
        (isWorkflowParallelRun(pending.id) || isProjectedParallelStage(pending))
      ) &&
      (!pendingInvocation || !isPipelineV2CheckInvocation(pending, pendingInvocation))
    ) {
      continue
    }
    try {
      await controller.withInvocationLock(pending.id, async () => {
        const run = await store.getV2(pending.id)
        if (
          (await dispatchWorkflowOperation(store, run, ports.workflowOperation, 'restore')) ||
          (await restoreWorkflowParallel?.(run))
        ) {
          return
        }
        const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
        if (
          invocation &&
          invocation.state !== 'reserved' &&
          run.state !== 'reconciliation_required' &&
          isPipelineV2CheckInvocation(run, invocation)
        ) {
          await recoverPipelineV2Check(store, ports, run, invocation)
        }
      })
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !['pipeline_invocation_still_running', 'pipeline_revision_conflict'].includes(error.message)
      ) {
        console.error('[pipelines] Check restore failed:', error)
      }
    }
  }
}
