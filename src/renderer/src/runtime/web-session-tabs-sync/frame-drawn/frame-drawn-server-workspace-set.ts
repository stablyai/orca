// Which server workspaces layout frames draw: a leaf, so store slices can ask without the sync graph.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

// Why one source per workspace: frames and the mirror writing the same tree would fight.
const frameDrawnWorktreeIdsByEnvironment = new Map<string, ReadonlySet<string>>()
/** Pure-client servers block legacy mirroring for every workspace (including those owned by other windows) except ones still awaiting handover. */
const pureClientUnadmittedByEnvironment = new Map<string, ReadonlySet<string>>()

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

/** Mark a server as pure-client (blocking legacy mirror writes for all workspaces except `unadmitted`), or clear on downgrade/removal. */
export function setPureClientServerEnvironment(
  environmentId: string,
  unadmitted: ReadonlySet<string> | null
): void {
  if (unadmitted === null) {
    pureClientUnadmittedByEnvironment.delete(environmentId)
    return
  }
  pureClientUnadmittedByEnvironment.set(environmentId, new Set(unadmitted))
}

export function frameDrawnServerWorkspaceIds(
  environmentId: string
): ReadonlySet<string> | undefined {
  return frameDrawnWorktreeIdsByEnvironment.get(environmentId)
}

export function isFrameDrawnServerWorkspace(environmentId: string, worktreeId: string): boolean {
  const unadmitted = pureClientUnadmittedByEnvironment.get(environmentId)
  if (unadmitted !== undefined) {
    return !unadmitted.has(worktreeId)
  }
  return frameDrawnWorktreeIdsByEnvironment.get(environmentId)?.has(worktreeId) ?? false
}

/** Switch point: a desktop write to a frame-drawn workspace keeps none of the mirror's ledgers. */
export function isServerFrameDrawnWorkspace(environmentId: string, worktreeId: string): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && isFrameDrawnServerWorkspace(environmentId, worktreeId)
}
