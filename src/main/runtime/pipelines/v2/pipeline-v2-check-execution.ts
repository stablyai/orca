import type { PipelineV2CompiledStage } from '../../../../shared/pipelines/v2/pipeline-v2-contracts'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineStorePort } from '../pipeline-store-port'
import {
  pipelineV2CheckCategory,
  pipelineV2CheckIdentity,
  pipelineV2CheckSubmission
} from './pipeline-v2-check-effect'
import { holdAfterCheckEffectError, writePipelineV2CheckCommand } from './pipeline-v2-check-write'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import { recoverPipelineV2Check } from './pipeline-v2-recovery'
import { matchesPipelineV2CheckPin } from './pipeline-v2-check-recovery'

export async function executePipelineV2Checks(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  stage: Extract<PipelineV2CompiledStage, { kind: 'checks' }>
): Promise<void> {
  let current = run
  try {
    const identity = pipelineV2CheckIdentity(run, invocation)
    if (!(await store.claimEffect(identity.effectId))) {
      throw new Error('pipeline_invocation_effect_unknown')
    }
    const bound = await writePipelineV2CheckCommand(store, current, invocation, {
      kind: 'bind',
      invocationId: invocation.id,
      dispatchId: invocation.id,
      session: {
        kind: 'checks',
        sessionId: 'runtime-checks',
        compatibilityKey: run.definitionDigest
      }
    })
    if (!bound || bound.revision !== current.revision + 1) {
      return
    }
    current = bound
    const {
      category: reported,
      body,
      results,
      ...process
    } = await ports.checks(current, stage.executor.checkIds)
    const observed = pipelineV2CheckCategory(stage.executor.checkIds, results)
    const category =
      process.process !== 'terminated' ||
      reported === 'unknown' ||
      (observed === 'passed' &&
        (reported !== 'passed' || process.terminationProof === 'windows_tree_stopped'))
        ? 'unknown'
        : observed
    const outcome = { body, results, category }
    await store.settleCheckEffectV2({ ...identity, ...process, outcome })
    const latest = await store.getV2(run.id)
    if (
      !matchesPipelineV2CheckPin(latest, identity) ||
      latest.state === 'reconciliation_required'
    ) {
      return
    }
    current = latest
    if (category !== 'unknown') {
      if ((await ports.sourceRevision(run.workspace)) !== invocation.sourceRevision) {
        throw new Error('pipeline_source_changed')
      }
      const submitted = await writePipelineV2CheckCommand(store, current, invocation, {
        kind: 'submit',
        invocationId: invocation.id,
        dispatchId: invocation.id,
        inputRevision: invocation.inputRevision,
        sourceRevision: invocation.sourceRevision,
        result: pipelineV2CheckSubmission(stage.checkOutcomeMap[category], outcome)
      })
      if (!submitted || submitted.activeInvocationId !== invocation.id) {
        return
      }
      current = submitted
    }
  } catch (error) {
    await holdAfterCheckEffectError(store, current, invocation, error)
    return
  }
  const active = current.invocations.find((value) => value.id === invocation.id)!
  await recoverPipelineV2Check(store, ports, current, active)
}
