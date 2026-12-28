import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrant } from './doc-preview-grant-registry'

/** `wake` for the preview's open; `background` after, so no later read can boot the host. */
export type DocPreviewReadIntent = ({ wake: true } | { background: true }) & { revision?: number }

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
  relativePath: string
): DocPreviewReadIntent {
  if (!parseRelayedWslHostEnvironmentId(grant.owner.environmentId)) {
    return { wake: true }
  }
  if (grant.openWakePending && relativePath === grant.entryRelativePath) {
    grant.openWakePending = false
    return { wake: true }
  }
  return { background: true }
}

// All ranges and visual images of one request use its pairing. A reload resolves it afresh.
const revisions = new WeakMap<AbortSignal, Promise<number>>()

export function previewPairingRevision(
  grant: DocPreviewGrant,
  signal: AbortSignal
): Promise<number> | undefined {
  if (!desktopServerCalls) {
    return undefined
  }
  let revision = revisions.get(signal)
  if (!revision) {
    revision = desktopServerCalls.revision(grant.owner.environmentId, signal)
    revisions.set(signal, revision)
  }
  return revision
}
