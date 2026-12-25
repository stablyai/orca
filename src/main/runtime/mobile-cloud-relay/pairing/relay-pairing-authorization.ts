import type { MobilePairingConnectionContext } from '../../rpc/server/runtime-rpc-pairing-types'
import type { DeviceCredentialInstallAuthorization } from '../control-channel/relay-control-requests'

// Derives install authorization only from immutable connection metadata, never from request params.
export function pairingAuthorizationForContext(
  context: MobilePairingConnectionContext,
  relayHostId: string
): DeviceCredentialInstallAuthorization | null {
  if (context.transport.transport === 'direct') {
    return { mode: 'authenticated-direct', directAuthId: context.connectionId }
  }
  if (context.transport.relayHostId !== relayHostId) {
    throw new Error('stale_relay_connection')
  }
  // A lane's connection was admitted for another share's device: never a basis to install on.
  return context.transport.credentialKind === 'invite' && !context.transport.carrier
    ? { mode: 'relay-basis', basisConnId: context.transport.basisConnId }
    : null
}
