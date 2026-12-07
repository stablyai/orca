import type { Socket } from 'node:net'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import type { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonWorkerLifecycle } from './daemon-worker-lifecycle'
import type { DaemonRequestRouter } from './daemon-request-router'
import { answerDaemonControlRequest } from './daemon-control-request'
import { answerTerminalLimitRequest } from './daemon-terminal-limit-protocol'
import { answerProviderRequest } from './daemon-provider-requests'
import { answerProviderRelayRequest } from '../provider-relay/provider-relay-requests'
import { answerAutomaticWorkRequest } from '../admission/daemon-automatic-work-protocol'
import type { DaemonHandoverController, DaemonHandoverContext } from './daemon-handover-requests'

type Dispatch = {
  connections: DaemonClientConnections
  lifecycle: DaemonServerLifecycle
  workerLifecycle: DaemonWorkerLifecycle
  requestRouter: DaemonRequestRouter
  terminalPolicy: Parameters<typeof answerTerminalLimitRequest>[1]
  terminalPolicyNonce: string
  providerWork: Parameters<typeof answerProviderRequest>[3]
  relays: Parameters<typeof answerProviderRelayRequest>[3]
  automaticWork: Parameters<typeof answerAutomaticWorkRequest>[1]
  endpoint: Parameters<typeof answerAutomaticWorkRequest>[2]
  handover: DaemonHandoverController
  handoverCtx: DaemonHandoverContext
}

export function dispatchDaemonControlRequest(
  socket: Socket,
  clientId: string,
  request: DaemonRequest,
  deps: Dispatch
): Promise<void> {
  if (request.type === 'cancelCreateOrAttach' || request.type === 'detach') {
    deps.workerLifecycle.cancel(clientId, socket, request.payload?.sessionId)
  }
  return answerDaemonControlRequest(
    socket,
    request,
    async () =>
      request.type === 'workerLifecycleControl'
        ? deps.workerLifecycle.control(clientId, socket, request.payload)
        : (answerTerminalLimitRequest(
            request,
            deps.terminalPolicy,
            deps.terminalPolicyNonce,
            deps.providerWork.acceptsProviderWork
          ) ??
          answerProviderRequest(
            request,
            deps.connections.get(clientId),
            socket,
            deps.providerWork
          ) ??
          answerProviderRelayRequest(
            request,
            deps.connections.get(clientId),
            socket,
            deps.relays
          ) ??
          answerAutomaticWorkRequest(request, deps.automaticWork, deps.endpoint) ??
          deps.handover.answer(request, clientId, deps.handoverCtx) ??
          deps.requestRouter.route(clientId, request, socket)),
    () => deps.lifecycle.startPendingShutdownReply(clientId, request.id)
  )
}
