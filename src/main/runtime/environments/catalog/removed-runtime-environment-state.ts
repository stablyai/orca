import type { Store } from '../../../persistence/loading-store/store'
import { forgetPortForwardsOfRemovedEnvironments } from '../port-forwarding/runtime-environment-port-forwards'
import { getRuntimeEnvironmentRegistryRoot } from './runtime-environment-registry-root'
import { forgetRemovedRuntimeEnvironments } from './runtime-environment-removal-hooks'
import { reconcileOrphanedRuntimeSessions } from './runtime-environment-session-reconcile'
import { readKnownRuntimeHostIds } from './runtime-known-host-ids'
import { forgetRemovedDefaultWorktreeHosts } from './removed-default-worktree-host'

/** The known hosts prove which are gone; their sessions and port forwards go with them. */
export async function retireStateOfRemovedEnvironments(store: Store): Promise<void> {
  const known = await readKnownRuntimeHostIds(getRuntimeEnvironmentRegistryRoot())
  if (known) {
    forgetRemovedDefaultWorktreeHosts(store, known)
  }
  // First, so a connection retired later has no unsaved texts to hand back to a dropped session.
  await forgetRemovedRuntimeEnvironments(known)
  try {
    reconcileOrphanedRuntimeSessions(store, known)
  } catch (error) {
    console.warn('[runtime-environments] orphaned session reconcile failed:', error)
  }
  await forgetPortForwardsOfRemovedEnvironments(known)
}
