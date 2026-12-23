import { isAgentMessageMethod } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeOrchestrationEnvelope } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeCallOptions } from './types'

/** The orchestration fields a runtime request carries, over the local socket or to a paired host. */
export function buildRuntimeRequestEnvelope(
  method: string,
  options: RuntimeCallOptions | undefined,
  orchestrationRequestId: string | undefined,
  compatibilityEnvelope: RuntimeOrchestrationEnvelope
): RuntimeOrchestrationEnvelope {
  return {
    orchestrationCapability: options?.orchestrationCapability,
    orchestrationContractVersion: method.startsWith('orchestration.')
      ? options?.orchestrationReplayOnly
        ? ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
        : ORCHESTRATION_CONTRACT_VERSION
      : // An agent send or steer retry may only replay its receipt; a fresh one carries no contract.
        isAgentMessageMethod(method) && options?.orchestrationReplayOnly
        ? ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
        : undefined,
    orchestrationRequestId,
    ...compatibilityEnvelope
  }
}
