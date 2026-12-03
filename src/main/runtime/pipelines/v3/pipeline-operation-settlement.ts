import { OperationObservation } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type { OperationDataCodec } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { ResourceAttempt } from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import type {
  OperationClaimPort,
  OperationIdentity,
  OperationJournalPort,
  OperationReceipt,
  RegisteredOperation
} from './pipeline-operation-contract'
import type { OperationStageAuthority } from './pipeline-operation-stage'
import { operationSha256 } from './pipeline-operation-registry'

export class PipelineOperationSettlement {
  constructor(
    private readonly ports: {
      codec: OperationDataCodec
      journal: OperationJournalPort
      claims: OperationClaimPort
      authority: OperationStageAuthority
    }
  ) {}

  async withoutEffect(
    current: OperationReceipt,
    disposition: OperationReceipt['disposition'],
    reason: string
  ): Promise<OperationReceipt> {
    const next = await this.ports.journal.update(current, {
      phase: 'settled',
      disposition,
      reason,
      effect: {
        receiptId: `${current.identity.invocation.effectId}:effect:${current.revision + 1}`,
        state: 'not_applied',
        observation: null
      }
    })
    await this.release(next)
    return next
  }

  async recordObservation(
    current: OperationReceipt,
    operation: RegisteredOperation,
    observation: OperationObservation,
    signal?: AbortSignal
  ): Promise<OperationReceipt> {
    const validated = OperationObservation.safeParse(observation)
    if (
      !validated.success ||
      validated.data.payloadDigest !== current.identity.payloadDigest ||
      (validated.data.state === 'applied' &&
        (current.identity.request.intent !== 'write' ||
          !matchesObservedTarget(current.identity, validated.data)))
    ) {
      return this.ports.journal.update(current, {
        disposition: 'transport_failure',
        reason: 'operation_observation_mismatch'
      })
    }
    const next = await this.ports.journal.update(current, {
      phase: 'settled',
      disposition: 'unknown',
      reason: 'operation_acceptance_pending',
      effect: {
        receiptId: `${current.identity.invocation.effectId}:effect:${current.revision + 1}`,
        state: validated.data.state,
        observation: validated.data
      }
    })
    await this.release(next)
    return this.accept(next, operation, signal)
  }

  async release(receipt: OperationReceipt): Promise<void> {
    if (receipt.effect.state === 'unknown' || receipt.identity.request.intent === 'command') {
      return
    }
    const { claims } = this.ports
    const { state, receiptId, observation } = receipt.effect
    const claim =
      receipt.claim ??
      (await claims.lookup(resourceAttempt(receipt.identity), receipt.identity.request.targetPin))
    if (claim) {
      const outcome = await claims.release(
        claim,
        state === 'applied'
          ? {
              state,
              receiptId: observation?.targetReceiptId ?? receiptId,
              ...(observation?.observed && { observed: observation.observed })
            }
          : { state, receiptId }
      )
      if (outcome.code !== 'released') {
        throw new Error(outcome.code)
      }
    }
  }

  async accept(
    current: OperationReceipt,
    operation: RegisteredOperation,
    signal?: AbortSignal
  ): Promise<OperationReceipt> {
    const { codec, journal, authority } = this.ports
    const { execution, effect, identity } = current
    const { requiredPostconditions, export: exports, intent } = operation.manifest.body
    const observation = effect.observation
    if (current.acceptance || execution?.state !== 'result' || !execution.result || !observation) {
      return current
    }
    if (signal?.aborted) {
      return this.acceptanceHold(current, 'interrupted', 'operation_acceptance_cancelled')
    }
    if (
      !observation.observed ||
      !matchesObservedTarget(identity, observation) ||
      (intent.kind === 'write' && effect.state !== 'applied') ||
      !requiredPostconditions.every(
        (id) =>
          Object.hasOwn(observation.postconditions, id) && observation.postconditions[id] === true
      )
    ) {
      return this.acceptanceHold(
        current,
        'postcondition_failed',
        'operation_postcondition_unproven'
      )
    }
    const result = execution.result
    const entries = Object.entries(exports)
    if (entries.some(([, source]) => !Object.hasOwn(result, source.key))) {
      return this.acceptanceHold(current, 'postcondition_failed', 'operation_export_missing')
    }
    const output = Object.fromEntries(entries.map(([key, source]) => [key, result[source.key]]))
    const authorized = await authority.accept(identity, output)
    if (authorized !== 'allowed') {
      const disposition = authorized === 'owner_wait' ? 'owner_wait' : 'interrupted'
      return this.acceptanceHold(current, disposition, authorized)
    }
    if (signal?.aborted) {
      return this.acceptanceHold(current, 'interrupted', 'operation_acceptance_cancelled')
    }
    return journal.update(current, {
      disposition: 'accepted',
      reason: null,
      acceptance: operationAcceptance(
        codec,
        { identity, execution, effect },
        observation.observed,
        observation.postconditions,
        output
      )
    })
  }

  private acceptanceHold(
    receipt: OperationReceipt,
    disposition: 'postcondition_failed' | 'owner_wait' | 'interrupted',
    reason: string
  ) {
    return receipt.disposition === disposition && receipt.reason === reason
      ? receipt
      : this.ports.journal.update(receipt, { disposition, reason })
  }
}

export function operationAcceptance(
  codec: OperationDataCodec,
  {
    identity,
    execution,
    effect
  }: Pick<OperationReceipt, 'identity' | 'effect'> & {
    execution: NonNullable<OperationReceipt['execution']>
  },
  target: NonNullable<OperationObservation['observed']>,
  postconditions: OperationObservation['postconditions'],
  output: Record<string, unknown>
) {
  const { effectId, invocationId, buildDigest } = identity.invocation
  return {
    receiptId: `${effectId}:acceptance:1`,
    candidateId: `${invocationId}:operation-result`,
    execution: { receiptId: execution.receiptId, digest: operationSha256(codec.encode(execution)) },
    effect: { receiptId: effect.receiptId, digest: operationSha256(codec.encode(effect)) },
    target,
    buildDigest,
    postconditions,
    output,
    outputDigest: operationSha256(codec.encode(output))
  }
}

export function resourceAttempt({ invocation }: OperationIdentity): ResourceAttempt {
  const { runId, visitId, invocationId, effectId, attemptId } = invocation
  return { runId, visitId, invocationId, effectId, attemptId }
}

function matchesObservedTarget(
  identity: OperationIdentity,
  observation: OperationObservation
): boolean {
  const { expected } = identity.request.targetPin
  if (expected.kind === 'absent') {
    return (
      identity.request.intent === 'write' &&
      observation.state === 'applied' &&
      Boolean(observation.observed)
    )
  }
  return (
    observation.observed?.instanceId === expected.instanceId &&
    observation.observed.incarnation === expected.incarnation
  )
}
