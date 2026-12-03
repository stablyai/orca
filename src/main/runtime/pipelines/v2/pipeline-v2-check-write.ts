import type {
  PipelineV2Command,
  PipelineV2Mutation
} from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineStorePort } from '../pipeline-store-port'
import { matchesPipelineV2CheckPin } from './pipeline-v2-check-recovery'

export function isPipelineStoreOutcomeUnknown(error: unknown): boolean {
  return error instanceof Error && error.message === 'pipeline_store_outcome_unknown'
}

function checkMutation(run: PipelineV2Run, command: PipelineV2Command): PipelineV2Mutation {
  return {
    requestId: `v2:${run.id}:${run.revision}:${command.kind}`,
    expectedRevision: run.revision,
    expectedInstanceId: run.workspace.instanceId,
    command
  }
}

function writeCheckCommand(
  store: PipelineStorePort,
  id: string,
  invocation: PipelineV2Invocation,
  mutation: PipelineV2Mutation
) {
  return store.commandV2(id, mutation, { invocationId: invocation.id, visitId: invocation.visitId })
}

async function holdPipelineV2Check(
  store: PipelineStorePort,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  reason: string
): Promise<void> {
  if (run.state === 'reconciliation_required') {
    return
  }
  try {
    await writeCheckCommand(
      store,
      run.id,
      invocation,
      checkMutation(run, { kind: 'uncertain', reason })
    )
  } catch (error) {
    if (
      !isPipelineStoreOutcomeUnknown(error) &&
      !(error instanceof Error && error.message === 'pipeline_revision_conflict')
    ) {
      throw error
    }
  }
}

async function readAfterLostReply<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch (error) {
    if (!isPipelineStoreOutcomeUnknown(error)) {
      throw error
    }
    return undefined
  }
}

export async function holdAfterCheckEffectError(
  store: PipelineStorePort,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  error: unknown
): Promise<void> {
  const reason =
    error instanceof Error && /^[a-z][a-z0-9_]{1,120}$/.test(error.message)
      ? error.message
      : 'pipeline_invocation_outcome_unknown'
  if (isPipelineStoreOutcomeUnknown(error)) {
    const current = await readAfterLostReply(() => store.getV2(run.id))
    if (
      current?.revision !== run.revision ||
      !matchesPipelineV2CheckPin(current, {
        invocationId: invocation.id,
        visitId: invocation.visitId
      })
    ) {
      return
    }
  }
  await holdPipelineV2Check(store, run, invocation, reason)
}

export async function writePipelineV2CheckCommand(
  store: PipelineStorePort,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  command: PipelineV2Command
): Promise<PipelineV2Run | undefined> {
  const mutation = checkMutation(run, command)
  try {
    return await writeCheckCommand(store, run.id, invocation, mutation)
  } catch (error) {
    if (!isPipelineStoreOutcomeUnknown(error)) {
      throw error
    }
    const receipt = await readAfterLostReply(() => store.receiptV2(run.id, mutation.requestId))
    if (receipt === undefined) {
      return undefined
    }
    if (receipt) {
      if (receipt.payloadDigest !== pipelineV2Fingerprint({ id: run.id, ...mutation })) {
        throw new Error('pipeline_request_conflict')
      }
      return readAfterLostReply(() => store.getV2(run.id))
    }
    const current = await readAfterLostReply(() => store.getV2(run.id))
    if (current?.revision === run.revision && command.kind !== 'uncertain') {
      await holdPipelineV2Check(store, run, invocation, 'pipeline_store_outcome_unknown')
    }
    return undefined
  }
}
