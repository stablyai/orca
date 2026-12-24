import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { ServerLink } from './server-address-policy'

export function serverLink(snapshot: RuntimeHostStatusSnapshot): ServerLink {
  if (snapshot.retired || snapshot.verification === 'blocked') {
    return 'off'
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
