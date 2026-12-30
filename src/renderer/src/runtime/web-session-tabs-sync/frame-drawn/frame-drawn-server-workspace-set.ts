// Which server workspaces layout frames draw: a leaf, so store slices can ask without the sync graph.
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { clearPendingBrowserActivity } from './frame-drawn-browser-activity'
import { clearPendingFrameDrawnFollowsForEnvironment } from './frame-drawn-follow-intent'

// Why one source per workspace: frames and the mirror writing the same tree would fight.
const frameDrawnWorktreeIdsByEnvironment = new Map<string, ReadonlySet<string>>()
/** Pure-client servers also block legacy mirroring for workspaces owned by other windows (filtered out of this window's frames). */
const pureClientBlockedWorkspaceByEnvironment = new Map<string, (worktreeId: string) => boolean>()
/** Pure-client paired servers whose handover settled (or loaded offline from last-seen): renderer skips all runtime:* saves. */
const frozenPureClientEnvs = new Set<string>()
const coldStartFrozenEnvs = new Set<string>()
const frozenChangedListeners = new Set<(environmentId: string, frozen: boolean) => void>()

/** Replace this environment’s frame-drawn set; leaving workspaces retain frames until resyncMirroredServerWorkspace replaces them. */
export function setFrameDrawnServerWorkspaces(
  environmentId: string,
  worktreeIds: ReadonlySet<string>
): void {
  if (worktreeIds.size === 0) {
    frameDrawnWorktreeIdsByEnvironment.delete(environmentId)
    clearPendingBrowserActivity(environmentId)
    clearPendingFrameDrawnFollowsForEnvironment(environmentId)
    return
  }
  for (const id of frameDrawnWorktreeIdsByEnvironment.get(environmentId) ?? []) {
    if (!worktreeIds.has(id)) {
      clearPendingBrowserActivity(environmentId, id)
    }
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

/** Drawn from this server's frames now; tabs only this computer holds can keep its groups alone. */
export function drawsServerWorkspaceFrames(
  groupsByWorktree: Readonly<Record<string, unknown>> | undefined,
  environmentId: string,
  worktreeId: string
): boolean {
  return (
    groupsByWorktree?.[worktreeId] !== undefined &&
    frameDrawnWorktreeIdsByEnvironment.get(environmentId)?.has(worktreeId) === true
  )
}

export function isFrameDrawnServerWorkspace(environmentId: string, worktreeId: string): boolean {
  if (frameDrawnWorktreeIdsByEnvironment.get(environmentId)?.has(worktreeId)) {
    return true
  }
  return pureClientBlockedWorkspaceByEnvironment.get(environmentId)?.(worktreeId) ?? false
}

/** A desktop write to a frame-drawn workspace keeps none of the mirror's ledgers. */
export function isServerFrameDrawnWorkspace(environmentId: string, worktreeId: string): boolean {
  return isFrameDrawnServerWorkspace(environmentId, worktreeId)
}

export function setPureClientPartitionFrozen(
  environmentId: string,
  frozen: boolean,
  options?: { readonly coldStart?: boolean }
): void {
  if (frozen) {
    const coldStart = options?.coldStart === true
    if (frozenPureClientEnvs.has(environmentId)) {
      if (!coldStart) {
        coldStartFrozenEnvs.delete(environmentId)
      }
      return
    }
    frozenPureClientEnvs.add(environmentId)
    if (coldStart) {
      coldStartFrozenEnvs.add(environmentId)
    }
    for (const listener of frozenChangedListeners) {
      listener(environmentId, true)
    }
    return
  }
  coldStartFrozenEnvs.delete(environmentId)
  if (frozenPureClientEnvs.delete(environmentId)) {
    for (const listener of frozenChangedListeners) {
      listener(environmentId, false)
    }
  }
}

export function listFrozenPureClientEnvs(): string[] {
  return [...frozenPureClientEnvs]
}

export function isColdStartFrozenPureClientEnv(environmentId: string): boolean {
  return coldStartFrozenEnvs.has(environmentId)
}

export function onPureClientPartitionFrozenChanged(
  listener: (environmentId: string, frozen: boolean) => void
): () => void {
  frozenChangedListeners.add(listener)
  return () => {
    frozenChangedListeners.delete(listener)
  }
}

export function onPureClientPartitionUnfrozen(
  listener: (environmentId: string) => void
): () => void {
  return onPureClientPartitionFrozenChanged((environmentId, frozen) => {
    if (!frozen) {
      listener(environmentId)
    }
  })
}

export function hasFrozenPureClientPartitions(): boolean {
  return frozenPureClientEnvs.size > 0
}

export function isPureClientPartitionFrozenHost(hostId: ExecutionHostId): boolean {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' && frozenPureClientEnvs.has(parsed.environmentId)
}
