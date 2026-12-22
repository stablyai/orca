// A paired machine's own WSL host forwards its ports through that machine: the tunnel rides a
// channel of the machine's relay socket naming the host, so it dials the guest's loopback, never
// the machine's. Its forwards are kept under the host's id and live and die with the machine.
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { PairedRuntimeTunnelSubscribe } from '../../../browser/network/execution-routes/paired-runtime-browser-network-transport'
import { relayedWslHostRefusal, subscribeRelayedWslHost } from './relayed-wsl-host-calls'

/** A relayed tunnel shares its machine's socket with terminals and every other call: a host that
 *  bounds nothing in flight (no connection window) could queue tens of MiB ahead of them. */
export const RELAYED_WSL_FORWARD_NEEDS_UPDATE =
  'This WSL host needs an Orca update to forward its ports through another computer.'

/** The paired machine a relayed WSL host's forwards dial; null for any other host. Throws when the
 *  machine can't relay to it now: an older one would run the forward on itself, on the wrong host. */
export function relayedWslForwardMachine(environmentId: string): string | null {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  if (!target) {
    return null
  }
  const refusal = relayedWslHostRefusal(target.pairedEnvironmentId)
  if (refusal) {
    throw new Error(refusal.message)
  }
  return target.pairedEnvironmentId
}

/** A relayed WSL host's tunnel, opened on its machine's relay socket; undefined for any other host.
 *  `background` dials never wake a host its machine stopped idle (E9). */
export function relayedWslForwardSubscribe(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  options: { background: boolean }
): PairedRuntimeTunnelSubscribe | undefined {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  if (!target) {
    return undefined
  }
  const executionHost = relayedWslExecutionHost(target)
  return (method, params, timeoutMs, callbacks, subscription) =>
    subscribeRelayedWslHost(pairedConnection, target.pairedEnvironmentId, executionHost, {
      method,
      params,
      timeoutMs,
      callbacks,
      idlePassive: options.background,
      signal: subscription.signal,
      channelCapabilities: subscription.clientCapabilities
    })
}

/** The relayed WSL hosts among these whose forwards ride this machine. */
export function relayedWslForwardHostsOf(
  pairedEnvironmentId: string,
  environmentIds: readonly string[]
): string[] {
  return environmentIds.filter(
    (id) => parseRelayedWslHostEnvironmentId(id)?.pairedEnvironmentId === pairedEnvironmentId
  )
}

/** Whether a host's forwards outlive this registry read: a relayed host's go with its machine. */
export function forwardHostKnown(environmentId: string, known: ReadonlySet<string>): boolean {
  const machine = parseRelayedWslHostEnvironmentId(environmentId)?.pairedEnvironmentId
  return known.has(environmentId) || (machine !== undefined && known.has(machine))
}
