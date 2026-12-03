import {
  OperationPin,
  type OperationDataCodec
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import {
  OperationInvocation,
  OperationTargetPin,
  type OperationRequest,
  type OperationScope
} from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  isOperationObject,
  type OperationClaimPort,
  type OperationIdentity,
  type OperationJournalPort,
  type OperationReceipt,
  type RegisteredOperation
} from './pipeline-operation-contract'
import {
  executeOperationProcess,
  prepareOperationProcess,
  supportsOperationProcess
} from './pipeline-operation-process'
import { ResourceClaim } from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import { PipelineOperationSettlement, resourceAttempt } from './pipeline-operation-settlement'
import { operationSha256, type PipelineOperationRegistry } from './pipeline-operation-registry'

export type OperationStageInput = {
  invocation: OperationInvocation
  operation: OperationPin
  targetPin: OperationTargetPin
  inputs: Record<string, unknown>
}

export type OperationStageAuthority = {
  authorize(
    identity: OperationIdentity,
    manifest: RegisteredOperation['manifest'],
    purpose: 'execute' | 'reconcile'
  ): Promise<'allowed' | 'grant_denied' | 'confirmation_required' | 'invocation_stale'>
  accept(
    identity: OperationIdentity,
    output: Record<string, unknown>
  ): Promise<'allowed' | 'owner_wait' | 'invocation_stale'>
}

class OperationDeliveryBlocked extends Error {
  constructor(
    reason: string,
    readonly disposition: 'blocked' | 'interrupted' = 'blocked'
  ) {
    super(reason)
  }
}

// Use only before dispatch, when the caller can still prove no delivery took place.
export async function assertOperationDeliveryAuthorized(
  authorize: () => ReturnType<OperationStageAuthority['authorize']>
): Promise<void> {
  let result
  try {
    result = await authorize()
  } catch (error) {
    const reason =
      error instanceof Error && /^[a-z][a-z0-9_]{1,120}$/.test(error.message)
        ? error.message
        : 'operation_delivery_authority_unavailable'
    throw new OperationDeliveryBlocked(reason)
  }
  if (result !== 'allowed') {
    throw new OperationDeliveryBlocked(result)
  }
}

type OperationStagePorts = {
  codec: OperationDataCodec
  registry: PipelineOperationRegistry
  journal: OperationJournalPort
  claims: OperationClaimPort
  authority: OperationStageAuthority
}

export class PipelineOperationStage {
  private readonly settlement: PipelineOperationSettlement

  constructor(private readonly ports: OperationStagePorts) {
    this.settlement = new PipelineOperationSettlement(ports)
  }

  async execute(input: OperationStageInput, signal?: AbortSignal): Promise<OperationReceipt> {
    const { codec, registry, journal, claims, authority } = this.ports
    const pin = OperationPin.parse(input.operation)
    const operation = registry.resolve(pin)
    const identity = this.identity(input, operation, pin)
    const allowed = await authority.authorize(identity, operation.manifest, 'execute')
    if (allowed !== 'allowed') {
      throw new Error(allowed)
    }
    const { receipt, created } = await journal.reserve(identity)
    if (!created) {
      return receipt
    }
    if (
      !supportsOperationProcess(operation) ||
      !operation.adapter.supports(identity.request.targetPin)
    ) {
      return this.settlement.withoutEffect(receipt, 'blocked', 'operation_target_unsupported')
    }
    const prepared = await prepareOperationProcess(operation).catch(() => undefined)
    if (!prepared) {
      return this.settlement.withoutEffect(receipt, 'blocked', 'operation_program_unavailable')
    }
    let current = receipt
    try {
      const owner = resourceAttempt(identity)
      const acquisition = await claims.acquire(owner, identity.request.targetPin)
      if (acquisition.code !== 'acquired') {
        return await this.settlement.withoutEffect(current, 'blocked', acquisition.code)
      }
      const claim = ResourceClaim.parse(acquisition.claim)
      if (
        codec.encode(claim.owner) !== codec.encode(owner) ||
        codec.encode(claim.target) !== codec.encode(identity.request.targetPin)
      ) {
        throw new Error('operation_claim_mismatch')
      }
      current = await journal.update(current, { phase: 'preparing', claim })
      const beforeSpawn = await authority.authorize(identity, operation.manifest, 'execute')
      if (
        beforeSpawn !== 'allowed' ||
        signal?.aborted ||
        (await claims.verify(claim)).code !== 'verified'
      ) {
        return await this.settlement.withoutEffect(
          current,
          'blocked',
          beforeSpawn !== 'allowed' ? beforeSpawn : 'operation_fence_unavailable'
        )
      }
      const execution = await executeOperationProcess(
        codec,
        operation,
        identity,
        claim,
        prepared,
        signal
      )
      current = await journal.update(current, { execution })
      if (execution.state !== 'result' || !execution.result) {
        return await this.settlement.withoutEffect(
          current,
          execution.state === 'result' ? 'invalid_result' : execution.state,
          execution.reason ?? 'operation_result_invalid'
        )
      }
      const beforeEffect = await authority.authorize(identity, operation.manifest, 'execute')
      if (
        beforeEffect !== 'allowed' ||
        signal?.aborted ||
        (await claims.verify(claim)).code !== 'verified'
      ) {
        return await this.settlement.withoutEffect(
          current,
          'blocked',
          beforeEffect !== 'allowed' ? beforeEffect : 'operation_fence_unavailable'
        )
      }
      current = await journal.update(current, { phase: 'applying' })
      let observation
      try {
        if (!signal?.aborted) {
          await assertOperationDeliveryAuthorized(() =>
            authority.authorize(identity, operation.manifest, 'execute')
          )
        }
        if (signal?.aborted) {
          throw new OperationDeliveryBlocked('operation_aborted_before_effect', 'interrupted')
        }
        observation = await operation.adapter.apply(identity, claim, execution.result, signal)
      } catch (error) {
        if (error instanceof OperationDeliveryBlocked) {
          return await this.settlement.withoutEffect(current, error.disposition, error.message)
        }
      }
      if (!observation) {
        return await journal.update(current, {
          disposition: 'transport_failure',
          reason: 'operation_effect_unconfirmed'
        })
      }
      return await this.settlement.recordObservation(current, operation, observation, signal)
    } finally {
      // Temporary program bytes are independent of the durable effect and may already be gone.
      await prepared.dispose().catch(() => {})
    }
  }

  async receipt(scope: OperationScope): Promise<OperationReceipt | undefined> {
    const receipt = await this.ports.journal.read(scope.effectId)
    if (!receipt) {
      return undefined
    }
    const { invocation } = receipt.identity
    if (
      invocation.hostId !== scope.hostId ||
      invocation.workspaceInstanceId !== scope.workspaceInstanceId ||
      invocation.projectId !== scope.projectId ||
      invocation.runId !== scope.runId ||
      invocation.invocationId !== scope.invocationId
    ) {
      return undefined
    }
    return receipt
  }

  async reconcile(
    scope: OperationScope,
    signal?: AbortSignal
  ): Promise<OperationReceipt | undefined> {
    const { registry, authority } = this.ports
    const current = await this.receipt(scope)
    if (!current) {
      return undefined
    }
    const operation = registry.resolve(current.identity.request.operation)
    const allowed = await authority.authorize(current.identity, operation.manifest, 'reconcile')
    if (allowed !== 'allowed') {
      throw new Error(allowed)
    }
    if (current.effect.state !== 'unknown') {
      await this.settlement.release(current)
      return this.settlement.accept(current, operation, signal)
    }
    if (current.phase === 'reserved' || current.phase === 'preparing') {
      return this.settlement.withoutEffect(
        current,
        'interrupted',
        'operation_effect_delivery_not_started'
      )
    }
    if (current.phase !== 'applying' || current.execution?.state !== 'result' || !current.claim) {
      throw new Error('operation_receipt_conflict')
    }
    const observed = await operation.adapter
      .observe(current.identity, current.claim)
      .catch(() => undefined)
    return observed
      ? this.settlement.recordObservation(current, operation, observed, signal)
      : current
  }

  private identity(input: OperationStageInput, operation: RegisteredOperation, pin: OperationPin) {
    const { codec } = this.ports
    const { intent } = operation.manifest.body
    const invocation = OperationInvocation.parse(input.invocation)
    const targetPin = OperationTargetPin.parse(input.targetPin)
    const inputText = codec.encode(input.inputs)
    const inputs = codec.decode(inputText)
    codec.validateValue(operation.manifest.body.input.schema, inputs)
    if (
      targetPin.namespace !== 'fixture.report' ||
      !isOperationObject(inputs) ||
      !Object.hasOwn(inputs, intent.instanceKeyFromInput) ||
      targetPin.slot.key !== inputs[intent.instanceKeyFromInput] ||
      targetPin.hostId !== invocation.hostId ||
      targetPin.slot.workspaceInstanceId !== invocation.workspaceInstanceId ||
      targetPin.namespace !== intent.namespace
    ) {
      throw new Error('operation_target_mismatch')
    }
    const request = {
      operation: pin,
      targetPin,
      inputs,
      intent: intent.kind
    } satisfies OperationRequest
    const requestText = codec.encode(request)
    return { invocation, request, requestText, payloadDigest: operationSha256(requestText) }
  }
}

export function operationStageDecision(receipt: OperationReceipt) {
  if (receipt.acceptance) {
    return { state: 'accepted' as const, acceptance: receipt.acceptance }
  }
  if (
    (receipt.effect.state === 'not_applied' &&
      (receipt.disposition === 'execution_failed' ||
        receipt.disposition === 'invalid_result' ||
        receipt.disposition === 'postcondition_failed')) ||
    (receipt.identity.request.intent === 'command' &&
      receipt.effect.state === 'applied' &&
      receipt.execution?.state === 'execution_failed' &&
      receipt.disposition === 'execution_failed')
  ) {
    return { state: 'failed' as const, receipt }
  }
  return { state: 'hold' as const, disposition: receipt.disposition, reason: receipt.reason }
}
