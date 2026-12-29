import type { RuntimeOrchestrationPart } from '../runtime-orchestration-part'
import type { AgentMailPart } from '../mailbox/agent-mail-part'

export type FederationRuntime = {
  parts: {
    orchestration: Pick<
      RuntimeOrchestrationPart,
      | 'syncOrchestrationFederatedDispatch'
      | 'getOrchestrationDb'
      | 'resolveOrchestrationWorkerServer'
      | 'callOrchestrationWorkerServer'
    >
    mail: Pick<AgentMailPart, 'notifyMessageArrived'>
  }
}
