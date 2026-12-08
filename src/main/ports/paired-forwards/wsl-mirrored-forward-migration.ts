import type { PairedSavedPortForward } from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../../ipc/runtime-environments/status/runtime-environment-verified-transitions'
import { NEXT_PORT_ATTEMPTS } from '../../ssh/port-forwarding/forward-local-port-choice'
import { forwardKey } from '../../ssh/port-forwarding/saved-port-forward-list'
import { listPairedPortForwards, restorePairedPortForwards } from './paired-port-forwards'
import {
  replaceSavedPairedPortForwards,
  savedPairedPortForwards
} from './paired-port-forward-saved'

export type MirroredLinkCleanup = {
  sharesLoopback: (environmentId: string) => Promise<boolean>
  /** The paired server's host key digest, for a record started with nothing saved. */
  hostKey: (environmentId: string) => Promise<string>
}

/** A saved forward a link click made, by its recorded source; `legacy` also matches the automatic
 *  ladder's shape on one saved before sources were kept. */
export function isLinkMadeForward(forward: PairedSavedPortForward, legacy: boolean): boolean {
  if (forward.source) {
    return forward.source === 'link'
  }
  return (
    legacy &&
    forward.label === undefined &&
    forward.localPort > forward.remotePort &&
    forward.localPort < forward.remotePort + NEXT_PORT_ATTEMPTS
  )
}

/** On a mirrored WSL host, drops saved link forwards every pass, and unsourced ladder-shaped ones once. */
async function dropMirroredLinkForwards(
  environmentId: string,
  { sharesLoopback, hostKey: readHostKey }: MirroredLinkCleanup
): Promise<void> {
  const saved = savedPairedPortForwards(environmentId)
  const legacy = !saved?.mirroredLinkForwardsDropped
  if (!legacy && !saved?.forwards.some((forward) => isLinkMadeForward(forward, false))) {
    return
  }
  // A failed check keeps every forward, as NAT needs them.
  if (!(await sharesLoopback(environmentId).catch(() => false))) {
    return
  }
  const hostKey =
    savedPairedPortForwards(environmentId)?.hostKeyFingerprint ?? (await readHostKey(environmentId))
  // Re-read after every await: a forward may have been saved meanwhile, or the server paired anew.
  const current = savedPairedPortForwards(environmentId)
  const pairing = current?.hostKeyFingerprint
  if ((saved && pairing !== saved.hostKeyFingerprint) || (current && pairing !== hostKey)) {
    return
  }
  const live = new Set(listPairedPortForwards(environmentId).map(forwardKey))
  // A live link forward stays saved, source and all; the first pass after a restart drops it.
  const forwards = (current?.forwards ?? []).filter(
    (forward) => live.has(forwardKey(forward)) || !isLinkMadeForward(forward, legacy)
  )
  // A live unsourced one only the shape rule catches leaves the marker off, so the next pass retries.
  const retry = forwards.some((forward) => !forward.source && isLinkMadeForward(forward, legacy))
  replaceSavedPairedPortForwards(environmentId, {
    hostKeyFingerprint: hostKey,
    forwards,
    ...(retry ? {} : { mirroredLinkForwardsDropped: true })
  })
}

/** Restores a reconnected server's saved forwards, after a mirrored WSL host's link cleanup. */
export async function restoreOrDropPairedPortForwards(
  environmentId: string,
  cleanup: MirroredLinkCleanup
): Promise<void> {
  try {
    await dropMirroredLinkForwards(environmentId, cleanup)
  } catch (error) {
    // The saved forwards still restore; the cleanup retries on the next pass.
    console.warn(`[port-forwards] Could not drop link forwards for ${environmentId}:`, error)
  }
  return restorePairedPortForwards(environmentId)
}

/** One restore pass each time a server comes back; an older server without forwarding restores none. */
export function restorePairedPortForwardsWhenVerified(
  cleanup: MirroredLinkCleanup
): (snapshot: RuntimeHostStatusSnapshot) => void {
  return trackRuntimeEnvironmentVerifiedTransitions((environmentId, snapshot) => {
    if (snapshot.status?.capabilities?.includes(NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY)) {
      void restoreOrDropPairedPortForwards(environmentId, cleanup)
    }
  })
}
