import type { ConnectionState } from '../transport/connection/connection-state'

/** Whether a paired host has refused this phone for good. A relay-paired host's direct
 *  `auth-failed` is not final (relay may still connect), so it waits for the link deadline. */
export function isBotLinkHostRefused(
  entry: { state: ConnectionState; pairingRejected: boolean },
  hasRelay: boolean
): boolean {
  return entry.pairingRejected || (entry.state === 'auth-failed' && !hasRelay)
}
