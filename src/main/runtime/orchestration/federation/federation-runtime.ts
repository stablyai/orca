import type { OrcaRuntimeService } from '../../orca-runtime'

export type FederationRuntime = Pick<
  OrcaRuntimeService,
  | 'syncOrchestrationFederatedDispatch'
  | 'getOrchestrationDb'
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
  | 'notifyMessageArrived'
  | 'reconcileLegacyWorkerTerminals'
  | 'bots'
  | 'ensureStructuredAgentSessionHost'
>
