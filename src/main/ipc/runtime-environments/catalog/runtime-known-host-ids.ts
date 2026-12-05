// Which hosts this computer still keeps: its saved paired servers and the agents shared with it. Every
// prune by host asks here, so a shared agent's host is never taken for a removed server.
import {
  keptSharedHostEnvironmentIds,
  sharedHostKey
} from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { pairedTeammateViewHost } from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { isTeammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'

/** Saved paired servers plus kept shares; a registry never written saves none. Null when either can't
 *  be read, so nothing is pruned on a guess. Mirrored in the window by `knownRuntimeHostIds`. */
export async function readKnownRuntimeHostIds(
  userDataPath: string
): Promise<ReadonlySet<string> | null> {
  // Read saved ids after the kept shares are ready, so a re-add completed during that wait is seen.
  const shared = await keptSharedHostEnvironmentIds()
  if (!shared) {
    return null
  }
  const saved = await readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false })
  return saved ? new Set([...saved, ...shared]) : null
}

/** Whether a host held under `environmentId` is still kept. A teammate view holds connections
 *  under its own id, never listed: it is kept while the host it reaches is, a paired server that
 *  is known or an agent shared with this computer that is still kept. */
export function isKeptRuntimeHost(environmentId: string, known: ReadonlySet<string>): boolean {
  if (known.has(environmentId)) {
    return true
  }
  const viewHost = pairedTeammateViewHost(environmentId)
  if (viewHost) {
    return known.has(viewHost)
  }
  return isTeammateViewOwner(environmentId) && sharedHostKey(environmentId) !== null
}
