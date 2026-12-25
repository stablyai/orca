import type { OrcaRuntimeService } from '../../orca-runtime'
import { captureStructuredAgentCliSource } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import {
  isRegistrationFencedUnsubscribe,
  type RpcContext,
  type RpcEnvelopeMeta,
  type RpcRequest,
  type RpcResponse
} from '../core'
import { traceTrackedRpcCall } from '../../../observability/slow-rpc-trace'
import { mapDispatcherError } from '../responses/dispatcher-error-response'
import { successResponse } from '../responses/rpc-response'
import { resolveRpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'

export type RpcDispatchStreamingOptions = Pick<
  RpcContext,
  | 'authenticatedCallerFingerprint'
  | 'connectionId'
  | 'windowKey'
  | 'signal'
  | 'clientId'
  | 'pairedDeviceId'
  | 'pairedDeviceParentId'
  | 'caller'
  | 'plugin'
  | 'clientKind'
  | 'clientCapabilities'
  | 'capabilitySource'
  | 'updateClientCapabilities'
  | 'pairing'
  | 'pairingDirectEndpoints'
  | 'pairingAdmin'
  | 'deviceSelf'
  | 'renewPhonePass'
  | 'mobileRelayHosts'
  | 'peerDesktops'
  | 'delegatedMobileDevices'
  | 'delegatedPhoneServerOffers'
  | 'pairedDesktopMobileOffers'
  | 'sendBinary'
  | 'registerBinaryStreamHandler'
  | 'registerBinaryMessageHandler'
> & {
  /** What the transport proved the caller may do; absent means this host's owner. */
  callerScope?: RpcCallerScope
  /** Aborts when the caller's connection closes; only for the dispatcher's own waits, never handlers. */
  connectionSignal?: AbortSignal
  /** In-process callers: runs after admission and feature waits, just before the handler; a throw
   *  refuses the call (a plugin revoked while its call waited). */
  beforeInvoke?: () => void
  /** In-process callers: sees a unary handler's own throw before it becomes an error answer. */
  onHandlerError?: (error: unknown) => void
}

export function rpcContextFromTransport(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  options: RpcDispatchStreamingOptions | undefined,
  orchestrationCaller: OrchestrationEntryCaller | undefined,
  params?: unknown
): RpcContext {
  return {
    runtime,
    signal: options?.signal,
    requestId: request.id,
    connectionId: options?.connectionId,
    windowKey: options?.windowKey,
    // Session tabs always need this fence. COMPAT(terminal request-addressed unsubscribe): terminal only for phones without `requestId`.
    // Capture before middleware yields to a replacement subscribe on the same connection.
    subscriptionRegistrationVersion: isRegistrationFencedUnsubscribe(request.method)
      ? runtime.getSubscriptionRegistrationVersion()
      : undefined,
    structuredAgentCliSourceEvidence:
      request.method === 'agentSession.create'
        ? captureStructuredAgentCliSource(
            () => runtime.getAgentProviderSessionRows(),
            cliSourceCoordinates(params),
            (source) => runtime.getStructuredAgentCliSourceRoute(source)
          )
        : undefined,
    clientId: options?.clientId,
    pairedDeviceId: options?.pairedDeviceId,
    pairedDeviceParentId: options?.pairedDeviceParentId,
    caller: resolveRpcCallerIdentity(options),
    plugin: options?.plugin,
    clientKind: options?.clientKind,
    callerScope: options?.callerScope,
    clientCapabilities: options?.clientCapabilities,
    capabilitySource: options?.capabilitySource,
    updateClientCapabilities: options?.updateClientCapabilities,
    authenticatedCallerFingerprint: options?.authenticatedCallerFingerprint,
    pairing: options?.pairing,
    pairingDirectEndpoints: options?.pairingDirectEndpoints,
    pairingAdmin: options?.pairingAdmin,
    deviceSelf: options?.deviceSelf,
    renewPhonePass: options?.renewPhonePass,
    mobileRelayHosts: options?.mobileRelayHosts,
    peerDesktops: options?.peerDesktops,
    delegatedMobileDevices: options?.delegatedMobileDevices,
    delegatedPhoneServerOffers: options?.delegatedPhoneServerOffers,
    pairedDesktopMobileOffers: options?.pairedDesktopMobileOffers,
    sendBinary: options?.sendBinary,
    registerBinaryStreamHandler: options?.registerBinaryStreamHandler,
    registerBinaryMessageHandler: options?.registerBinaryMessageHandler,
    orchestrationCaller
  }
}

function cliSourceCoordinates(params: unknown) {
  if (!params || typeof params !== 'object' || !('resumeFrom' in params)) {
    return undefined
  }
  const resume = params.resumeFrom
  if (!resume || typeof resume !== 'object' || !('cliSource' in resume)) {
    return undefined
  }
  const source = resume.cliSource
  return source &&
    typeof source === 'object' &&
    'workspaceId' in source &&
    typeof source.workspaceId === 'string' &&
    'paneKey' in source &&
    typeof source.paneKey === 'string'
    ? { workspaceId: source.workspaceId, paneKey: source.paneKey }
    : undefined
}

export function traceRemoteUnaryCall(
  request: RpcRequest,
  options: RpcDispatchStreamingOptions | undefined,
  meta: RpcEnvelopeMeta,
  run: () => Promise<unknown>
): Promise<RpcResponse> {
  const signals = [options?.signal, options?.connectionSignal]
  return traceTrackedRpcCall(
    { scope: 'remote-server', method: request.method, params: request.params, signals },
    () =>
      run().then(
        (result) => successResponse(request.id, meta, result),
        (error) => mapDispatcherError(request, meta, error)
      )
  )
}
