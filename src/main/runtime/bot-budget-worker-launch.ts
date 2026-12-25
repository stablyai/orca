import { isDispatchMutationMessageType } from '../../shared/rpc-contract/orchestration/orchestration-params'
import type { OrchestrationPartyIdentity } from '../../shared/orchestration/mailbox/orchestration-party-identity'
import {
  requireBotBudgetLaunchAdmission,
  recordBotBudgetUnsupportedWork
} from './bot-budget-launch-admission'
import type { OrcaRuntimeService } from './orca-runtime'
import type { startLocalWorker } from './rpc/methods/orchestration/worker/start/local-worker-start'
import type { FederatedWorkerStartRequest } from './orchestration/legacy-remote-home/federated-worker-start-request'

export function admitBotBudgetWorkerLaunch(
  args: Parameters<typeof startLocalWorker>[0],
  workspaceId?: string
) {
  return requireBotBudgetLaunchAdmission(args.runtime, {
    caller: args.coordinator,
    dispatchIds: [
      args.params.retryOf,
      args.followUp?.of,
      args.followUp?.custodian,
      args.helperCreator?.id
    ],
    handles: [args.params.terminal],
    workspaceIds: workspaceId ? [workspaceId] : []
  })
}

export function admitBotBudgetFederatedLaunch(args: FederatedWorkerStartRequest) {
  return requireBotBudgetLaunchAdmission(args.runtime, {
    caller: args.callerSession,
    dispatchIds: [args.params.retryOf]
  })
}

export function recordBotBudgetWorkerLaunch(
  runtime: OrcaRuntimeService,
  botIds: readonly string[],
  dispatchId: string
) {
  return recordBotBudgetUnsupportedWork(runtime, botIds, `dispatch:${dispatchId}`, true)
}

export function requireBotBudgetWorkerMail(runtime: OrcaRuntimeService, to: string, type: string) {
  return botBudgetMailStartsWork(type)
    ? requireBotBudgetLaunchAdmission(
        runtime,
        to.startsWith('dispatch:')
          ? { dispatchIds: [to.slice(9)] }
          : to.startsWith('run:')
            ? { runIds: [to.slice(4)] }
            : { handles: [to] }
      )
    : Promise.resolve([])
}

export function admitRemoteBudget(
  runtime: OrcaRuntimeService,
  caller: OrchestrationPartyIdentity | null,
  params: { retryOf?: string },
  creator?: { id: string }
) {
  return requireBotBudgetLaunchAdmission(runtime, {
    caller,
    dispatchIds: [params.retryOf, creator?.id]
  })
}

export function botBudgetMailStartsWork(type: string): boolean {
  return !isDispatchMutationMessageType(type)
}
