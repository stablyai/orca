// Runs the runtime's own send or reply as the grant's session.
import { randomUUID } from 'node:crypto'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import { BridgeRefusal, receiptRequestId } from './orchestration-bridge-schemas'

export async function dispatchApproved(
  runtime: OrcaRuntimeService,
  grant: OrchestrationBridgeGrant,
  of: {
    operation: 'send' | 'reply'
    requestId: string
    params: Record<string, unknown>
    /** Runs inside the receipt, right before the effect; throwing leaves no row. */
    approve: () => Promise<void>
    signal: AbortSignal
  }
): Promise<unknown> {
  let thrown: unknown
  const response = await new RpcDispatcher({
    runtime,
    methods: ORCHESTRATION_METHODS
  }).dispatch(
    {
      id: randomUUID(),
      authToken: 'codex-orchestration-bridge',
      method: `orchestration.${of.operation}`,
      params: of.params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: receiptRequestId(grant.sessionId, of.operation, of.requestId),
      orchestrationCompatibilityEvidence: { agentSessionId: grant.sessionId }
    },
    {
      caller: { kind: 'local-cli' },
      signal: of.signal,
      beforeEffect: of.approve,
      onHandlerError: (error) => {
        thrown = error
      }
    }
  )
  if (response.ok) {
    return response.result
  }
  if (thrown instanceof BridgeRefusal) {
    throw thrown
  }
  if (response.error.code === 'request_mismatch') {
    throw new BridgeRefusal(
      'request_id_conflict',
      'This requestId was already used for a different message. Nothing was sent.'
    )
  }
  if (thrown instanceof OrchestrationError && thrown.code === 'operation_unknown') {
    throw new BridgeRefusal(
      'outcome_unknown',
      'An earlier try with this requestId was cut off, so that message may have been sent. Have the person check with the bot before sending it again under a new requestId.'
    )
  }
  // Only the code: the runtime's own text can name bots and paths this workspace may not see.
  throw new BridgeRefusal(
    'send_failed',
    `Orca refused the message (${response.error.code}), so nothing was sent.`
  )
}
