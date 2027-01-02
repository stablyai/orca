import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { workspaceOwnerInputs } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** The store slices a workspace's owning server derives from. */
export function routingInputs(state: AppState, statuses: RuntimeStatuses): unknown[] {
  return [
    state.repos,
    selectWorktreesByRepo(state),
    selectDetectedWorktreesByRepo(state),
    // A folder workspace's file route comes from its folder record.
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.restoredRuntimeHostIdByWorkspaceSessionKey,
    state.runtimeEnvironments,
    state.wslMovedProjects,
    statuses
  ]
}

/** Compared by reference: store slices are replaced, never edited in place. */
export function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

/** Ignore active host selection so a host twin cannot let a paired server overwrite the primary bare-key bucket. */
export function ownedServerEnvironmentId(state: AppState, key: string): string | null {
  return mirroredRuntimeEnvironmentIdForWorkspace(
    state.activeWorkspaceExecutionHostId
      ? { ...state, activeWorkspaceExecutionHostId: null }
      : state,
    key
  )
}

/** Every workspace this window mirrors from this server, visited or not: its frames are the only source of its tabs. */
export function serverDraws(environmentId: string): (state: AppState) => (key: string) => boolean {
  return (state) => (key) => ownedServerEnvironmentId(state, key) === environmentId
}

export function createFrameFilter(
  getState: () => AppState,
  getGated: () => ReadonlySet<string>,
  owns: (key: string) => boolean,
  admit: (key: string) => boolean
) {
  let previousInputs: unknown[] | undefined
  return (listed: readonly string[], liveFrame: boolean) => {
    const gated = getGated()
    if (listed.length === 0) {
      previousInputs = undefined
      return { keys: new Set<string>(), added: [] }
    }
    const state = getState()
    const inputs = workspaceOwnerInputs(state)
    // A live frame can reuse admitted owners. Routing and handover notifications always recheck.
    const reuse = liveFrame && previousInputs && sameValues(previousInputs, inputs)
    if (reuse && listed.length === gated.size && listed.every((key) => gated.has(key))) {
      return { keys: gated, added: [] }
    }
    // Handover may re-enter before this selection is complete.
    previousInputs = undefined
    const keys = new Set<string>()
    const added: string[] = []
    for (const key of listed) {
      const present = getGated().has(key)
      const stillOwned = reuse && present && getState() === state
      if (!stillOwned && !owns(key)) {
        continue
      }
      if (!present) {
        if (!admit(key)) {
          continue
        }
        added.push(key)
      }
      keys.add(key)
    }
    previousInputs = keys.size > 0 && getState() === state ? inputs : undefined
    // A nested handover can change which workspaces still need a redraw.
    const current = getGated()
    return { keys, added: current === gated ? added : [...keys].filter((key) => !current.has(key)) }
  }
}
