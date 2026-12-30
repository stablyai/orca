import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { WorkerStartInput } from '../../rpc/methods/orchestration/worker/start/worker-start-input'
import type { WorkerStartMutation } from '../../rpc/methods/orchestration/worker/start/worker-start-mutation'

export type FederatedWorkerStartRequest = {
  params: WorkerStartInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  /** Called only once preflight passes, so a refused start binds no new Run. */
  bindRunId: () => string
  task?: { id: string; spec: string; status: string }
  taskDeps: string[] | undefined
  orchestrationMutation?: WorkerStartMutation
  /** The coordinator's resolved session, when it is one; recorded as the Dispatch creator. */
  callerSession?: OrchestrationEntryCaller
  /** Who the call came from (`startingDispatchCreator`): whose work this worker is. */
  callerScope?: RpcCallerScope
  /** Whom the turn it was called from is for (`startedWorkIsFor`). */
  startedFor?: readonly BotRequestAsker[]
  /** The handoff mail this worker is started for (`handoffOfWorkerStart`). */
  handoffMessageId?: string
}

export function workerFederationProtocol(capabilities: RuntimeStatus['capabilities']) {
  const supportsControlMail = capabilities?.includes(
    ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
  )
  return supportsControlMail &&
    capabilities?.includes(ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY)
    ? ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
    : supportsControlMail
      ? ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
      : 1
}
