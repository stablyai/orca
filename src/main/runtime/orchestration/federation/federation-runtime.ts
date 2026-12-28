import type { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentMailPart } from '../mailbox/agent-mail-part'

export type FederationRuntime = Pick<
  OrcaRuntimeService,
  | 'syncOrchestrationFederatedDispatch'
  | 'getOrchestrationDb'
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
> & { parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> } }
