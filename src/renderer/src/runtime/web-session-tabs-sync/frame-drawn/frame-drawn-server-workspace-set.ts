// Which server workspaces layout frames draw: a leaf, so store slices can ask without the sync graph.
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

// Why one source per workspace: frames and the mirror writing the same tree would fight.
const frameDrawnWorktreeIdsByEnvironment = new Map<string, ReadonlySet<string>>()
/** Pure-client servers also block legacy mirroring for workspaces owned by other windows (filtered out of this window's frames). */
const pureClientBlockedWorkspaceByEnvironment = new Map<string, (worktreeId: string) => boolean>()
/** Pure-client paired servers whose handover settled (or loaded offline from last-seen): renderer skips all runtime:* saves. */
const frozenPureClientEnvs = new Set<string>()
const unfrozenListeners = new Set<(environmentId: string) => void>()

/** Replace this environment’s frame-drawn set; leaving workspaces retain frames until resyncMirroredServerWorkspace replaces them. */
export function setFrameDrawnServerWorkspaces(
  environmentId: string,
  worktreeIds: ReadonlySet<string>
): void {
  if (worktreeIds.size === 0) {
    frameDrawnWorktreeIdsByEnvironment.delete(environmentId)
    return
  }
  frameDrawnWorktreeIdsByEnvironment.set(environmentId, new Set(worktreeIds))
}

/** Mark a pure-client server's non-owned workspace mirror blocker, or clear on downgrade/removal. */
export function setPureClientServerEnvironment(
  environmentId: string,
  blocksMirroring: ((worktreeId: string) => boolean) | null
): void {
  if (blocksMirroring === null) {
    pureClientBlockedWorkspaceByEnvironment.delete(environmentId)
    return
  }
  pureClientBlockedWorkspaceByEnvironment.set(environmentId, blocksMirroring)
}

export function frameDrawnServerWorkspaceIds(
  environmentId: string
): ReadonlySet<string> | undefined {
  return frameDrawnWorktreeIdsByEnvironment.get(environmentId)
}

export function isFrameDrawnServerWorkspace(environmentId: string, worktreeId: string): boolean {
  if (frameDrawnWorktreeIdsByEnvironment.get(environmentId)?.has(worktreeId)) {
    return true
  }
  return pureClientBlockedWorkspaceByEnvironment.get(environmentId)?.(worktreeId) ?? false
}

/** Switch point: a desktop write to a frame-drawn workspace keeps none of the mirror's ledgers. */
export function isServerFrameDrawnWorkspace(environmentId: string, worktreeId: string): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && isFrameDrawnServerWorkspace(environmentId, worktreeId)
}

export function setPureClientPartitionFrozen(environmentId: string, frozen: boolean): void {
  if (frozen) {
    frozenPureClientEnvs.add(environmentId)
    return
  }
  if (frozenPureClientEnvs.delete(environmentId)) {
    for (const listener of unfrozenListeners) {
      listener(environmentId)
    }
  }
}

export function onPureClientPartitionUnfrozen(
  listener: (environmentId: string) => void
): () => void {
  unfrozenListeners.add(listener)
  return () => {
    unfrozenListeners.delete(listener)
  }
}

export function hasFrozenPureClientPartitions(): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && frozenPureClientEnvs.size > 0
}

export function isPureClientPartitionFrozenHost(hostId: ExecutionHostId): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' && frozenPureClientEnvs.has(parsed.environmentId)
}

export function resetPureClientPartitionFrozenForTests(): void {
  frozenPureClientEnvs.clear()
}
