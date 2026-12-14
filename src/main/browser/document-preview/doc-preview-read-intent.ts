import { parseRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrant } from './doc-preview-grant-registry'

/** `wake` for the preview's open; untagged after, so a host listed idle is read passively. */
export type DocPreviewReadIntent = { wake?: true }

/**
 * The intent of one preview read. On a relayed WSL host only the entry load of a grant a person
 * opened wakes, and only once: a page's timer, auto-refresh or location.reload() later re-reads
 * the entry untagged, so it can't wake a host listed idle (E9). The entry load rather than a time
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
  return {}
}
