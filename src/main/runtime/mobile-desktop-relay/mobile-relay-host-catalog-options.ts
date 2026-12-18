import type { RecipeEnvironmentDescription } from '../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

export type MobileRelayRecipeEnvironmentLookup = (
  hostId: string
) => ReadonlyMap<string, RecipeEnvironmentDescription>
export type MobileRelayAsleepRuntimesLookup = (
  environmentId: string
) => readonly EphemeralVmRuntimeRecord[]

/** A paired server's workspace as the plugin host's active-workspace context needs it. */
export type PairedWorkspaceContext = {
  worktreeId: string
  path: string
  branch: string
  displayName: string
}

/** Reuse quiet rows briefly after receipt (spans a phone's 3 s signal floor + RTT); watched changes still invalidate via sentAt > quietSince. */
export const RELAYED_ROWS_REUSE_MS = 6_000

/** Below a plugin's 2 s readContext poll; a miss answers null instead of holding the call. */
export const PAIRED_WORKSPACE_CONTEXT_FETCH_TIMEOUT_MS = 1_500
/** A workspace the server does not list must not turn every poll into a worktree.ps. */
export const PAIRED_WORKSPACE_CONTEXT_MISS_REFETCH_MS = 10_000
