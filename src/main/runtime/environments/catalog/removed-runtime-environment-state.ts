import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isRelayedThroughAny } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { Store } from '../../../persistence/loading-store/store'
import { forgetPortForwardsOfRemovedEnvironments } from '../port-forwarding/runtime-environment-port-forwards'
import { getRuntimeEnvironmentRegistryRoot } from './runtime-environment-registry-root'
import { forgetRemovedRuntimeEnvironments } from './runtime-environment-removal-hooks'
import { reconcileOrphanedRuntimeSessions } from './runtime-environment-session-reconcile'
import { isKeptRuntimeHost, readKnownRuntimeHostIds } from './runtime-known-host-ids'

/** The known hosts prove which are gone; their sessions and port forwards go with them. */
export async function retireStateOfRemovedEnvironments(store: Store): Promise<void> {
  const known = await readKnownRuntimeHostIds(getRuntimeEnvironmentRegistryRoot())
  // First, so a connection retired later has no unsaved texts to hand back to a dropped session.
  await forgetRemovedRuntimeEnvironments(known)
  try {
    reconcileOrphanedRuntimeSessions(store, known)
    forgetDefaultWorktreeHostOfRemovedEnvironment(store, known)
  } catch (error) {
    console.warn('[runtime-environments] forgetting state of removed servers failed:', error)
  }
  await forgetPortForwardsOfRemovedEnvironments(known)
}

/** New chats and worktrees would keep starting on a host that is gone. */
function forgetDefaultWorktreeHostOfRemovedEnvironment(
  store: Pick<Store, 'getSettings' | 'updateSettings'>,
  known: ReadonlySet<string> | null
): void {
  const host = parseExecutionHostId(
    normalizeDefaultWorktreeHostId(store.getSettings().defaultWorktreeHostId)
  )
  if (
    known &&
    host?.kind === 'runtime' &&
    !isKeptRuntimeHost(host.environmentId, known) &&
    !isRelayedThroughAny(host.environmentId, known)
  ) {
    store.updateSettings({ defaultWorktreeHostId: null }, { notifyListeners: true })
  }
}
