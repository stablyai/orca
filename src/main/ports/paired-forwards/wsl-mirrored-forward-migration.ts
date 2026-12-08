import type { PairedSavedPortForward } from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../../ipc/runtime-environments/status/runtime-environment-verified-transitions'
import { NEXT_PORT_ATTEMPTS } from '../../ssh/port-forwarding/forward-local-port-choice'
import { restorePairedPortForwards } from './paired-port-forwards'
import {
  replaceSavedPairedPortForwards,
  savedPairedPortForwards
} from './paired-port-forward-saved'

type SharesLoopback = (environmentId: string) => Promise<boolean>

/** A saved forward a link click made: by its recorded source, else by the automatic ladder's shape. */
export function isLinkMadeForward(forward: PairedSavedPortForward): boolean {
  if (forward.source) {
    return forward.source === 'link'
  }
  // Saved paired forwards all dial the server's loopback; a link's took the next free port above its own.
  return (
    forward.label === undefined &&
    forward.localPort > forward.remotePort &&
    forward.localPort < forward.remotePort + NEXT_PORT_ATTEMPTS
  )
}

/** Once per mirrored WSL host, drops saved forwards link clicks made; live forwards and the tunnel stay. */
async function dropMirroredLinkForwardsOnce(
  environmentId: string,
  sharesLoopback: SharesLoopback
): Promise<void> {
  const saved = savedPairedPortForwards(environmentId)
  if (!saved?.forwards.length || saved.mirroredLinkForwardsDropped) {
    return
  }
  // A failed check keeps every forward, as NAT needs them.
  if (!(await sharesLoopback(environmentId).catch(() => false))) {
    return
  }
  const current = savedPairedPortForwards(environmentId)
  if (current?.hostKeyFingerprint !== saved.hostKeyFingerprint) {
    return
  }
  replaceSavedPairedPortForwards(environmentId, {
    hostKeyFingerprint: current.hostKeyFingerprint,
    forwards: current.forwards.filter((forward) => !isLinkMadeForward(forward)),
    mirroredLinkForwardsDropped: true
  })
}

/** Restores a reconnected server's saved forwards, after a mirrored WSL host's one-time link cleanup. */
export async function restoreOrDropPairedPortForwards(
  environmentId: string,
  sharesLoopback: SharesLoopback
): Promise<void> {
  await dropMirroredLinkForwardsOnce(environmentId, sharesLoopback)
  return restorePairedPortForwards(environmentId)
}

/** One restore pass each time a server comes back; an older server without forwarding restores none. */
export function restorePairedPortForwardsWhenVerified(
  sharesLoopback: SharesLoopback
): (snapshot: RuntimeHostStatusSnapshot) => void {
  return trackRuntimeEnvironmentVerifiedTransitions((environmentId, snapshot) => {
    if (snapshot.status?.capabilities?.includes(NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY)) {
      void restoreOrDropPairedPortForwards(environmentId, sharesLoopback)
    }
  })
}
