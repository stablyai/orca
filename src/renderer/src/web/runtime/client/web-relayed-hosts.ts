// The SSH hosts this browser's server shares with it (runtime.client-relay.v1). Each call goes on
// the server's own socket and names the host.
import {
  BinaryChannelOpcode,
  decodeBinaryChannelFrame,
  encodeBinaryChannelFrame
} from '#shared/remote-runtime/protocol/runtime-binary-channel'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost,
  toRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostsFrom } from '#shared/remote-runtime/relay/relayed-wsl-host-rows'
import type { RelayedWslHostMachine } from '#shared/remote-runtime/relay/relayed-wsl-host-view'
import type {
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { translate } from '@/i18n/i18n'
import { RuntimeConnectionChangedBeforeSendError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from './web-runtime-request-registry'
import type { WebRuntimeSubscriptionCallbacks } from './web-runtime-subscription-contract'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironmentOrNull,
  resolveEnvironment
} from './web-runtime-session'

const LIST_TIMEOUT_MS = 10_000

export type WebRuntimeRoute = {
  /** The pairing the request travels on. */
  environment: StoredWebRuntimeEnvironment
  /** Set when that server relays the request to one of its hosts. */
  relayed: RelayedWslHostTarget | null
}

export function resolveWebRuntimeRoute(selector: string): WebRuntimeRoute {
  const relayed = parseRelayedWslHostEnvironmentId(selector)
  return { environment: resolveEnvironment(relayed?.pairedEnvironmentId ?? selector), relayed }
}

/** What a relayed request adds to its envelope; nothing for the server itself. */
export function relayedRequestRoute(relayed: RelayedWslHostTarget | null): {
  executionHost?: `runtime:${string}`
} {
  return relayed ? { executionHost: relayedWslExecutionHost(relayed) } : {}
}

function vouchesForRelay(environment: StoredWebRuntimeEnvironment): boolean {
  const snapshot = getClientForEnvironment(environment).statusOwner?.read()
  return (
    snapshot?.verification === 'verified' &&
    !snapshot.retired &&
    snapshot.status?.capabilities?.includes(RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY) === true
  )
}

/** Why a relayed request may not go out; null when it may. A server that never vouched for the
 *  relay would ignore `executionHost` and run the request on itself. */
export function relayedRequestRefusal(
  route: WebRuntimeRoute,
  method: string
): RuntimeRpcFailure | null {
  if (!route.relayed || vouchesForRelay(route.environment)) {
    return null
  }
  return {
    id: method,
    ok: false,
    error: {
      code: 'remote_runtime_unavailable',
      message: translate(
        'web.relayedHosts.serverNotReady',
        'Your Orca server isn’t ready to reach this host. Reconnect to the server, then try again.'
      ),
      data: { requestSent: false }
    }
  }
}

// The runtime each relayed host last answered with; a caller may expect only that one.
const runtimeIdByHost = new Map<string, string>()

/** Only a host's own answer names its runtime. The server's refusals name the server's, which may
 *  have restarted since the request was queued. */
export function noteRelayedHostAnswer(
  { relayed }: WebRuntimeRoute,
  response: RuntimeRpcResponse<unknown>
): void {
  const runtimeId = response.ok ? response._meta.runtimeId : undefined
  if (relayed && runtimeId && runtimeId !== requireActiveEnvironmentOrNull()?.runtimeId) {
    runtimeIdByHost.set(toRelayedWslHostEnvironmentId(relayed), runtimeId)
  }
}

export function relayedHostRuntimeMatches(
  relayed: RelayedWslHostTarget,
  expectedRuntimeId: string
): boolean {
  return runtimeIdByHost.get(toRelayedWslHostEnvironmentId(relayed)) === expectedRuntimeId
}

/** Checked when a relayed request is queued and again as it is sent: the server or the host may
 *  have changed while it waited for a connection. */
export function assertRelayedRequestCurrent(
  route: WebRuntimeRoute,
  method: string,
  expectedRuntimeId: string | undefined
): void {
  const refusal = relayedRequestRefusal(route, method)
  if (refusal) {
    throw new Error(refusal.error.message)
  }
  if (
    route.relayed &&
    expectedRuntimeId !== undefined &&
    !relayedHostRuntimeMatches(route.relayed, expectedRuntimeId)
  ) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
}

/** The SSH hosts the paired server shares with this browser. A failed read answers null, so the
 *  window keeps what it last read. Its WSL hosts are left out: they stop when idle, and a browser
 *  has no rules yet for which of its calls may wake one. */
export async function listWebRelayedHosts(
  onlyMachineId?: string
): Promise<RelayedWslHostMachine[]> {
  const environment = requireActiveEnvironmentOrNull()
  if (!environment || (onlyMachineId !== undefined && onlyMachineId !== environment.id)) {
    return []
  }
  const failed = [{ pairedEnvironmentId: environment.id, hosts: null }]
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return failed
  }
  try {
    if (!vouchesForRelay(environment)) {
      return failed
    }
    const response = await getClientForEnvironment(environment).call(
      MOBILE_RELAY_HOSTS_LIST_METHOD,
      undefined,
      { timeoutMs: LIST_TIMEOUT_MS }
    )
    return response.ok
      ? [
          {
            pairedEnvironmentId: environment.id,
            hosts: relayedWslHostsFrom(environment, response.result, true).filter(
              (host) => host.sshTargetId !== undefined
            )
          }
        ]
      : failed
  } catch {
    return failed
  }
}

// Each stream has a socket of its own, so one channel per socket is enough.
export const RELAYED_STREAM_BINARY_CHANNEL = 1

/** The server routes a relayed stream's binary frames by channel; the frames inside are unchanged. */
export function relayedStreamCallbacks(
  callbacks: WebRuntimeSubscriptionCallbacks
): WebRuntimeSubscriptionCallbacks {
  const { onBinary } = callbacks
  return onBinary
    ? {
        ...callbacks,
        onBinary: (bytes) => {
          const frame = decodeBinaryChannelFrame(bytes)
          if (
            frame?.channel === RELAYED_STREAM_BINARY_CHANNEL &&
            frame.opcode === BinaryChannelOpcode.Data
          ) {
            onBinary(frame.payload)
          }
        }
      }
    : callbacks
}

export function relayedStreamBinaryFrame(payload: Uint8Array<ArrayBufferLike>): Uint8Array {
  return encodeBinaryChannelFrame({
    opcode: BinaryChannelOpcode.Data,
    channel: RELAYED_STREAM_BINARY_CHANNEL,
    payload
  })
}
