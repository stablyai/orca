// Which hosts this computer still keeps: its saved paired servers and the agents shared with it. Every
// prune by host asks here, so a shared agent's host is never taken for a removed server.
import { keptSharedHostEnvironmentIds } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'

/** Saved paired servers plus kept shares; a registry never written saves none. Null when either can't
 *  be read, so nothing is pruned on a guess. Mirrored in the window by `knownRuntimeHostIds`. */
export async function readKnownRuntimeHostIds(
  userDataPath: string
): Promise<ReadonlySet<string> | null> {
  const [saved, shared] = await Promise.all([
    readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false }),
    keptSharedHostEnvironmentIds()
  ])
  return saved && shared ? new Set([...saved, ...shared]) : null
}
