import { DaemonConnectionLostError } from '../daemon/protocol/daemon-errors'
import { readProviderRelayErrorCode } from '../daemon/protocol/provider-relay-error'
import type { ProviderRelayDetachPolicy } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'

/** A detach policy, or a function read once nothing more is read. */
export type RelayedDetachPolicy = ProviderRelayDetachPolicy | (() => ProviderRelayDetachPolicy)

/**
 * Sends `relayDetach` for a child that already unbound locally, retrying once on the same live,
 * unbound, non-quit connection so transient RPC failures don't leave a lingering self-attachment
 * on older daemons.
 */
export async function sendRelayedProviderDetach(
  current: boolean,
  options: { channel: ProviderRelayChannel; relayId: string; quitting?: () => boolean },
  policy: RelayedDetachPolicy,
  onSettled: () => void
): Promise<void> {
  try {
    if (!current) {
      return
    }
    const { channel, relayId } = options
    const resolved = typeof policy === 'function' ? policy() : policy
    const connectionGeneration = channel.client?.getAuthenticatedConnectionGeneration?.()
    try {
      await channel.detach(relayId, resolved)
    } catch (error) {
      const retryable =
        options.quitting?.() !== true &&
        !channel.isBound?.(relayId) &&
        channel.client?.isConnected?.() !== false &&
        (connectionGeneration === undefined ||
          channel.client?.getAuthenticatedConnectionGeneration?.() === connectionGeneration) &&
        !(error instanceof DaemonConnectionLostError) &&
        readProviderRelayErrorCode(error) !== 'relay_not_found'
      if (!retryable) {
        throw error
      }
      await channel.detach(relayId, resolved)
    }
  } finally {
    onSettled()
  }
}
