import type { DefaultWorktreeHostSettings } from '#shared/execution-host/default-worktree-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { parseExecutionHostId, toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isRelayedThroughAny } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { isKeptRuntimeHost } from './runtime-known-host-ids'

/** The settings slice these removals touch, so a full Store and a test stub both satisfy it. */
export type RemovedDefaultWorktreeHostStore = {
  getSettings(): DefaultWorktreeHostSettings
  updateSettings(
    updates: DefaultWorktreeHostSettings,
    options: { notifyListeners: true }
  ): unknown
}

function clearDefaultWorktreeHost(store: RemovedDefaultWorktreeHostStore): void {
  store.updateSettings({ defaultWorktreeHostId: null }, { notifyListeners: true })
}

/** Turns the default worktree host back to Automatic when it named the server being removed. */
export function forgetRemovedEnvironmentAsDefaultWorktreeHost(
  store: RemovedDefaultWorktreeHostStore,
  environmentId: string
): void {
  const saved = normalizeDefaultWorktreeHostId(store.getSettings().defaultWorktreeHostId)
  if (saved !== toRuntimeExecutionHostId(environmentId)) {
    return
  }
  clearDefaultWorktreeHost(store)
}

/** Clears a saved runtime default whose server is no longer kept; Local, SSH and kept hosts stay. */
export function forgetRemovedDefaultWorktreeHosts(
  store: RemovedDefaultWorktreeHostStore,
  known: ReadonlySet<string>
): void {
  const saved = normalizeDefaultWorktreeHostId(store.getSettings().defaultWorktreeHostId)
  const parsed = parseExecutionHostId(saved)
  if (
    parsed?.kind !== 'runtime' ||
    isKeptRuntimeHost(parsed.environmentId, known) ||
    isRelayedThroughAny(parsed.environmentId, known)
  ) {
    return
  }
  clearDefaultWorktreeHost(store)
}
