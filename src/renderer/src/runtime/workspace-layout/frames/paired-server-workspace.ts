import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { buildHostIdByWorktreeId } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import type { HostIdByWorktreeId } from '@/lib/workspace/persistence/workspace-session-host-split'
import type { AppState } from '@/store/types'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'

/** Whether a paired server mirrors each workspace's layout, so main's frames draw none of it. */
export function pairedServerMirrors(state: AppState): (key: string) => boolean {
  let hostIdOf: HostIdByWorktreeId | null = null
  return (key) => {
    hostIdOf ??= buildHostIdByWorktreeId(state)
    return parseExecutionHostId(hostIdOf(key))?.kind === 'runtime'
  }
}

/** The paired server whose frames draw `worktreeId` now, or null when none does. */
export function frameDrawnServerEnvironmentId(state: AppState, worktreeId: string): string | null {
  const environmentId = mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId)
  return environmentId && isFrameDrawnServerWorkspace(environmentId, worktreeId)
    ? environmentId
    : null
}
