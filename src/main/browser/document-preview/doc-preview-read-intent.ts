import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import type { ServerPairing } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrant } from './doc-preview-grant-registry'

/** `wake` for the preview's open; `background` after, so no later read can boot the host. */
export type DocPreviewReadIntent = ({ wake: true } | { background: true }) & {
  pairing?: ServerPairing
  signal?: AbortSignal
}

/**
 * The intent of one preview read. On a relayed WSL host only the entry load of a grant a person
 * opened wakes, and only once. Every other read is background: a restored preview's reads, and
 * a page's timer, auto-refresh or location.reload(). Not untagged: that is passive only once the
 * machine has listed the host idle, so before its first list, or between an idle stop and the next
 * list, an untagged read would boot the distro. The entry load rather than a time
 * window: a waking distro can outlast any short window, and a page can reload inside a long one.
 * Reload re-mints the grant from a fresh gesture. Other hosts keep waking (#46567).
 */
export function takeDocPreviewReadIntent(
  grant: DocPreviewGrant,
  relativePath: string,
  signal: AbortSignal
): DocPreviewReadIntent {
  const request = desktopServerCalls ? { signal, pairing: previewPairing(signal) } : {}
  if (!parseRelayedWslHostEnvironmentId(grant.owner.environmentId)) {
    return { ...request, wake: true }
  }
  if (grant.openWakePending && relativePath === grant.entryRelativePath) {
    grant.openWakePending = false
    return { ...request, wake: true }
  }
  return { ...request, background: true }
}

const pairings = new WeakMap<AbortSignal, ServerPairing>()
function previewPairing(signal: AbortSignal): ServerPairing {
  let pairing = pairings.get(signal)
  if (!pairing) {
    pairing = {}
    pairings.set(signal, pairing)
  }
  return pairing
}
