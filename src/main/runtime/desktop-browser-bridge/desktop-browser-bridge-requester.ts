import { BROWSER_CLIENT_HOST_REQUEST_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-host-request-protocol'
import {
  getActiveRpcDesktopBridgeRequester,
  type ActiveRpcDesktopBridgeRequester
} from '../rpc/callers/active-call'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import {
  desktopBrowserBridgePeerKey,
  isDesktopBrowserBridgeHostEnabled
} from './desktop-browser-bridge-host-state'
import {
  getDesktopBrowserBridgeRoutingState,
  peekDesktopBrowserBridgeRoutingState,
  type DesktopBrowserBridgeRequesterKey
} from './desktop-browser-bridge-routing-state'

/** Only transport-proven paired Electron desktops (never paired servers/CLIs, web, delegated, mobile, or bot-share) may pin SSH bridge routing. */
export function desktopBrowserBridgeRequesterPeerKey(
  context: {
    clientKind?: 'mobile' | 'runtime'
    pairedDeviceId?: string
    pairedDeviceParentId?: string
    callerScope?: RpcCallerScope
    clientCapabilities?: readonly string[]
    deviceSelf?: { clientInstanceId(): string | undefined }
  },
  fallbackClientInstanceId?: string
): string | undefined {
  return context.clientKind === 'runtime' &&
    context.pairedDeviceId &&
    context.pairedDeviceParentId === undefined &&
    context.callerScope?.kind !== 'bot-share' &&
    !(context.callerScope?.kind === 'runtime-paired' && context.callerScope.browser === true) &&
    context.clientCapabilities?.includes(BROWSER_CLIENT_HOST_REQUEST_CAPABILITY) === true
    ? desktopBrowserBridgePeerKey(
        context.pairedDeviceId,
        context.deviceSelf?.clientInstanceId() ?? fallbackClientInstanceId
      )
    : undefined
}

export function activeRpcDesktopBridgeRequester(
  context: Parameters<typeof desktopBrowserBridgeRequesterPeerKey>[0] & {
    caller?: { kind: string }
  },
  evidence?: { agentSessionId?: string; terminalHandle?: string }
): ActiveRpcDesktopBridgeRequester | undefined {
  if (!isDesktopBrowserBridgeHostEnabled()) {
    return undefined
  }
  const peerKey = desktopBrowserBridgeRequesterPeerKey(context)
  if (peerKey) {
    return { peerKey }
  }
  return context.caller?.kind === 'local-cli' && evidence
    ? { agentSessionId: evidence.agentSessionId, terminalHandle: evidence.terminalHandle }
    : undefined
}

export function noteDesktopBrowserBridgeRequesterFromActiveCall(
  runtime: { getRuntimeId(): string },
  key: DesktopBrowserBridgeRequesterKey,
  options?: {
    fallbackParentTerminalHandle?: string
    active?: ActiveRpcDesktopBridgeRequester
  }
): void {
  if (!isDesktopBrowserBridgeHostEnabled() || !key.id) {
    return
  }
  const active = options?.active ?? getActiveRpcDesktopBridgeRequester()
  if (active?.peerKey) {
    getDesktopBrowserBridgeRoutingState(runtime).setRequester(key, active.peerKey, {
      preserveExisting: true
    })
    return
  }
  const terminalHandle = active?.terminalHandle ?? options?.fallbackParentTerminalHandle
  if (active?.agentSessionId || terminalHandle) {
    peekDesktopBrowserBridgeRoutingState(runtime)?.inheritRequester(
      key,
      {
        agentSessionId: active?.agentSessionId,
        terminalHandle
      },
      { preserveExisting: true }
    )
  }
}

export function captureDesktopBrowserBridgeRequesterPin(runtime: {
  getRuntimeId(): string
}): (key: DesktopBrowserBridgeRequesterKey, fallbackParentTerminalHandle?: string) => void {
  if (!isDesktopBrowserBridgeHostEnabled()) {
    return () => {}
  }
  const active = getActiveRpcDesktopBridgeRequester()
  return (key, fallbackParentTerminalHandle) =>
    noteDesktopBrowserBridgeRequesterFromActiveCall(runtime, key, {
      fallbackParentTerminalHandle,
      active
    })
}

export function captureDesktopBrowserBridgeSessionCreatePin(
  runtime: { getRuntimeId(): string },
  sessionId?: string
): <
  T extends
    | { ok: true; replayed?: boolean; value: { sessionId: string } }
    | { ok: false; refusal?: { details?: { reason?: string } } }
>(
  pending: Promise<T>
) => Promise<T> {
  const pin = captureDesktopBrowserBridgeRequesterPin(runtime)
  return async (pending) => {
    const result = await pending
    if (result.ok && !result.replayed) {
      pin({ kind: 'session', id: result.value.sessionId })
    } else if (!result.ok && sessionId && result.refusal?.details?.reason === 'tabUnconfirmed') {
      // Tab publication can fail after durable commit; keep the creator pin so a replayed retry retains affinity.
      pin({ kind: 'session', id: sessionId })
    }
    return result
  }
}

export function noteDesktopBrowserBridgeInputRequester(
  runtime: { getRuntimeId(): string },
  key: DesktopBrowserBridgeRequesterKey,
  peerKey: string | undefined
): void {
  if (isDesktopBrowserBridgeHostEnabled() && peerKey) {
    getDesktopBrowserBridgeRoutingState(runtime).setRequester(key, peerKey)
  }
}
