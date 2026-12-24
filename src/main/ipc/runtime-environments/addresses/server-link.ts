import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { ServerLink } from './server-address-policy'

export function serverLink(snapshot: RuntimeHostStatusSnapshot): ServerLink {
  if (snapshot.retired) {
    return 'off'
  }
  if (snapshot.verification === 'blocked') {
    // On another network this address can be someone else's Orca; the server's others still count.
    return snapshot.blockedReason === 'incompatible' ? 'down' : 'off'
  }
  if (snapshot.transport === 'ready') {
    return 'up'
  }
  if (snapshot.transport === 'disconnected' || snapshot.verification === 'unavailable') {
    return 'down'
  }
  // An older server has no control socket, so its answered check is all there is.
  return snapshot.verification === 'verified' && snapshot.transport === 'unknown'
    ? 'up'
    : 'connecting'
}
