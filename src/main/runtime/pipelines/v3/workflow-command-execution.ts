import { realpath } from 'node:fs/promises'
import {
  digestPipelineJson,
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import type {
  WorkflowEnvelope,
  WorkflowOperationStage
} from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'
import type {
  OperationEffect,
  OperationInvocation,
  OperationRequest
} from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type {
  OperationExecution,
  OperationJournalPort,
  OperationReceipt
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'
import { operationAcceptance } from './pipeline-operation-settlement'
import { workflowOperationCodec } from './workflow-operation-host'
import {
  assertWorkspaceCommandLaunch,
  executeWorkspaceCommand,
  prepareWorkspaceCommand,
  workspaceCommandOutput
} from './workflow-command-process'

export function workflowCommandError(error: unknown, fallback: string) {
  return error instanceof Error && /^pipeline_[a-z_]{1,100}$/.test(error.message)
    ? error.message
    : fallback
}

type WorkspaceCommandExecution = {
  workspace: string
  definition: WorkflowCommandDefinition
  invocation: OperationInvocation
  request: Extract<OperationRequest, { intent: 'command' }>
  inputs: PipelineJsonObject
  journal: Pick<OperationJournalPort, 'reserve' | 'update'>
  validateCurrent(): Promise<void>
  plan: WorkflowEnvelope['body']['plan']
  stage: WorkflowOperationStage
}

function unlaunchedCommand(
  { journal, invocation }: WorkspaceCommandExecution,
  prior: OperationReceipt,
  disposition: 'blocked' | 'interrupted',
  reason: string
) {
  return journal.update(prior, {
    phase: 'settled',
    disposition,
    reason,
    effect: {
      receiptId: `${invocation.effectId}:effect:${prior.revision + 1}`,
      state: 'not_applied',
      observation: null
    }
  })
}

async function commandReceipt(
  context: WorkspaceCommandExecution,
  applying: OperationReceipt,
  prepared: Awaited<ReturnType<typeof prepareWorkspaceCommand>>
) {
  const { definition, invocation, request, validateCurrent, plan, stage } = context
  const startedAt = Date.now()
  const result = await executeWorkspaceCommand(definition, prepared).catch(() => undefined)
  const stdout = result?.stdoutBytes
  const execution: OperationExecution = {
    receiptId: `${invocation.effectId}:execution:1`,
    runner: 'operation.workspaceCommand@1',
    executor: definition,
    claim: null,
    startedAt,
    finishedAt: Date.now(),
    state: 'transport_failure',
    exitCode: result?.code ?? null,
    signal: result?.signal ?? null,
    timedOut: result?.timedOut ?? false,
    outputTruncated: result?.outputTruncated ?? false,
    terminationProof: result?.treeTerminationProof ?? null,
    stdoutBytes: stdout?.length ?? 0,
    stdoutDigest: stdout ? operationSha256(stdout) : null
  }
  if (
    !result?.treeTerminationProof ||
    result.code === null ||
    result.signal ||
    result.timedOut ||
    result.outputTruncated
  ) {
    return context.journal.update(applying, {
      execution,
      disposition: 'transport_failure',
      reason: result?.timedOut
        ? 'pipeline_command_timeout'
        : result?.outputTruncated
          ? 'pipeline_command_output_limit'
          : 'pipeline_command_execution_unconfirmed'
    })
  }
  let output: PipelineJsonObject | undefined
  let workspaceVerified = false
  try {
    await validateCurrent()
    workspaceVerified = true
    if (result.code === 0) {
      output = await workspaceCommandOutput(definition, prepared.root, stdout)
      assertDataValue(output, stage.outputSchema, plan.$defs)
      await validateCurrent()
      execution.state = 'result'
      execution.result = output
    } else {
      execution.state = 'execution_failed'
      execution.reason = 'pipeline_command_exit_code'
    }
  } catch (error) {
    output = undefined
    execution.state = 'invalid_result'
    execution.reason = workflowCommandError(error, 'pipeline_command_result_invalid')
  }
  const { expected } = request.targetPin
  if (expected.kind !== 'existing') {
    throw new Error('pipeline_command_workspace_changed')
  }
  const target = { instanceId: expected.instanceId, incarnation: expected.incarnation }
  const receiptId = `${invocation.effectId}:effect:${applying.revision + 1}`
  const postconditions = {
    processExited: true,
    ...(output && { resultValidated: true }),
    ...(output && definition.result.kind === 'artifact' && { artifactRead: true })
  }
  const effect: OperationEffect = {
    receiptId,
    state: 'applied',
    observation: {
      state: 'applied',
      targetReceiptId: execution.receiptId,
      payloadDigest: applying.identity.payloadDigest,
      observed: workspaceVerified ? target : null,
      observedContentDigest: output
        ? definition.result.kind === 'artifact' && typeof output.sha256 === 'string'
          ? output.sha256
          : digestPipelineJson(output)
        : null,
      postconditions
    }
  }
  const acceptance = output
    ? operationAcceptance(
        workflowOperationCodec,
        { identity: applying.identity, execution, effect },
        target,
        postconditions,
        output
      )
    : null
  return context.journal.update(applying, {
    phase: 'settled',
    execution,
    effect,
    acceptance,
    disposition: acceptance
      ? 'accepted'
      : execution.state === 'execution_failed'
        ? 'execution_failed'
        : 'invalid_result',
    reason: execution.reason ?? null
  })
}

export async function runWorkspaceCommand(
  context: WorkspaceCommandExecution,
  prior?: OperationReceipt
) {
  const { definition, invocation, request, journal, validateCurrent, workspace } = context
  if (prior) {
    if (prior.phase === 'reserved') {
      return unlaunchedCommand(
        context,
        prior,
        'interrupted',
        'pipeline_command_dispatch_not_started'
      )
    }
    if (prior.acceptance || prior.disposition === 'execution_failed') {
      await validateCurrent()
    }
    if (prior.acceptance && definition.result.kind === 'artifact') {
      const verified = await workspaceCommandOutput(
        definition,
        await realpath(workspace),
        undefined
      )
      if (digestPipelineJson(verified) !== prior.acceptance.outputDigest) {
        throw new Error('pipeline_command_artifact_changed')
      }
    }
    return prior
  }
  const requestText = encodePipelineJson(request)
  const { receipt, created } = await journal.reserve({
    invocation,
    request,
    requestText,
    payloadDigest: operationSha256(requestText)
  })
  if (!created) {
    return receipt
  }
  let prepared
  try {
    prepared = await prepareWorkspaceCommand(definition, workspace, context.inputs)
  } catch (error) {
    return unlaunchedCommand(
      context,
      receipt,
      'blocked',
      workflowCommandError(error, 'pipeline_command_program_unavailable')
    )
  }
  try {
    const applying = await journal.update(receipt, { phase: 'applying' })
    try {
      await validateCurrent()
      await assertWorkspaceCommandLaunch(definition, workspace, prepared)
    } catch (error) {
      return await unlaunchedCommand(
        context,
        applying,
        'blocked',
        workflowCommandError(error, 'pipeline_command_authority_unavailable')
      )
    }
    return await commandReceipt(context, applying, prepared)
  } finally {
    await prepared.dispose().catch(() => {})
  }
}
