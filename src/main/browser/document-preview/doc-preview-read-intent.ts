import { parseRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrant } from './doc-preview-grant-registry'

export type DocPreviewReadIntent = { wake: true } | { background: true }

/** A relayed WSL host wakes only for a preview a person opened; a restored or mounted one reads
 *  idle-passively. Other hosts keep waking: opening a preview is the user's own act (#46567). */
export function docPreviewReadIntent(grant: DocPreviewGrant): DocPreviewReadIntent {
  return grant.wake || !parseRelayedWslHostEnvironmentId(grant.owner.environmentId)
    ? { wake: true }
    : { background: true }
}
