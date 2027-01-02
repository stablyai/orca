import type { OrcaRuntimeService } from '../../orca-runtime'
import { captureStructuredAgentCliSource } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { isRegistrationFencedUnsubscribe, type RpcContext, type RpcRequest } from '../core'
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
  | 'pairedDeviceHeldByOneClient'
  | 'pairedDeviceSince'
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
  | 'registerBrowserTunnelFrameHandler'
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
  /** Monotonic timestamp when the transport frame reached the server. */
  receivedAt?: number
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
      ? runtime.parts.events.subscriptions.getRegistrationVersion()
      : undefined,
    structuredAgentCliSourceEvidence:
      request.method === 'agentSession.create'
        ? captureStructuredAgentCliSource(
            () => runtime.parts.agents.getAgentProviderSessionRows(),
            cliSourceCoordinates(params),
            (source) => runtime.parts.chatHost.getStructuredAgentCliSourceRoute(source)
          )
        : undefined,
    clientId: options?.clientId,
    pairedDeviceId: options?.pairedDeviceId,
    pairedDeviceHeldByOneClient: options?.pairedDeviceHeldByOneClient,
    pairedDeviceSince: options?.pairedDeviceSince,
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
    registerBrowserTunnelFrameHandler: options?.registerBrowserTunnelFrameHandler,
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
