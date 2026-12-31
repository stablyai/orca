// Which server workspaces layout frames draw: a leaf, so store slices can ask without the sync graph.
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { clearPendingBrowserActivity } from './frame-drawn-browser-activity'
import { clearPendingFrameDrawnFollowsForEnvironment } from './frame-drawn-follow-intent'

// Why one source per workspace: frames and the mirror writing the same tree would fight.
const frameDrawnWorktreeIdsByEnvironment = new Map<string, ReadonlySet<string>>()
const frameDrawnEnvsByWorktreeId = new Map<string, Set<string>>()
/** Pure-client servers also block legacy mirroring for workspaces owned by other windows (filtered out of this window's frames). */
const pureClientBlockedWorkspaceByEnvironment = new Map<string, (worktreeId: string) => boolean>()
/** Pure-client paired servers whose handover settled (or loaded offline from last-seen): renderer skips all runtime:* saves. */
const frozenPureClientEnvs = new Set<string>()
const coldStartFrozenEnvs = new Set<string>()
const frozenChangedListeners = new Set<(environmentId: string, frozen: boolean) => void>()

const unlinkFrameDrawn = (envId: string, wtId: string) => {
  const envs = frameDrawnEnvsByWorktreeId.get(wtId)
  void (envs?.delete(envId) && !envs.size && frameDrawnEnvsByWorktreeId.delete(wtId))
}

/** Replace this environment’s frame-drawn set; leaving workspaces retain frames until resyncMirroredServerWorkspace replaces them. */
export function setFrameDrawnServerWorkspaces(
  environmentId: string,
  worktreeIds: ReadonlySet<string>
): void {
  const prev = frameDrawnWorktreeIdsByEnvironment.get(environmentId)
  if (worktreeIds.size === 0) {
    prev?.forEach((id) => unlinkFrameDrawn(environmentId, id))
    frameDrawnWorktreeIdsByEnvironment.delete(environmentId)
    clearPendingBrowserActivity(environmentId)
    clearPendingFrameDrawnFollowsForEnvironment(environmentId)
    return
  }
  for (const id of prev ?? []) {
    if (!worktreeIds.has(id)) {
      unlinkFrameDrawn(environmentId, id)
      clearPendingBrowserActivity(environmentId, id)
    }
  }
  worktreeIds.forEach((id) => {
    if (!prev?.has(id)) {
      const s = frameDrawnEnvsByWorktreeId.get(id) ?? new Set<string>()
      frameDrawnEnvsByWorktreeId.set(id, s.add(environmentId))
    }
  })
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

export const frameDrawnServerEnvsForWorkspace = (wt: string): ReadonlySet<string> | undefined =>
  frameDrawnEnvsByWorktreeId.get(wt)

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
  id: string,
  frozen: boolean,
  o?: { readonly coldStart?: boolean }
): void {
  const had = frozenPureClientEnvs.has(id)
  void (frozen ? frozenPureClientEnvs.add(id) : frozenPureClientEnvs.delete(id))
  void (frozen && o?.coldStart
    ? !had && coldStartFrozenEnvs.add(id)
    : coldStartFrozenEnvs.delete(id))
  void (had !== frozen && frozenChangedListeners.forEach((l) => l(id, frozen)))
}

export const listFrozenPureClientEnvs = () => [...frozenPureClientEnvs]
export const isColdStartFrozenPureClientEnv = (id: string) => coldStartFrozenEnvs.has(id)
export const onPureClientPartitionFrozenChanged = (
  fn: (environmentId: string, frozen: boolean) => void
) => (frozenChangedListeners.add(fn), () => void frozenChangedListeners.delete(fn))
export const onPureClientPartitionUnfrozen = (fn: (environmentId: string) => void) =>
  onPureClientPartitionFrozenChanged((id, f) => void (!f && fn(id)))

export function hasFrozenPureClientPartitions(): boolean {
  return frozenPureClientEnvs.size > 0
}

export function isPureClientPartitionFrozenHost(hostId: ExecutionHostId): boolean {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' && frozenPureClientEnvs.has(parsed.environmentId)
}
