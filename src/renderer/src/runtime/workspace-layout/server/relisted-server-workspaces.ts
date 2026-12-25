// A server's worktree list can leave out a workspace that its layout stream still holds. The window then
// purges it, and no frame would bring it back once it is listed again.

import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { frameDrawnServerWorkspaceIds } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resyncLayoutFrames } from '../frames/layout-frame-position'
import { sameValues } from './server-layout-frame-routing-inputs'

/** At each store change: a purged workspace that is listed again draws from a fresh snapshot, to which main attaches the texts it kept. */
export function redrawRelistedWorkspaces(
  environmentId: string,
  flushTexts: () => Promise<boolean>
): (state: AppState) => void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const purged = new Set<string>()
  let groups: AppState['groupsByWorktree'] = {}
  let lists: readonly unknown[] = []
  return (state) => {
    const { groupsByWorktree } = state
    if (groupsByWorktree !== groups) {
      for (const key of frameDrawnServerWorkspaceIds(environmentId) ?? []) {
        if (groups[key] && !groupsByWorktree[key]) {
          purged.add(key)
        }
      }
      groups = groupsByWorktree
    }
    if (purged.size === 0) {
      return
    }
    const next = [
      selectWorktreesByRepo(state),
      selectDetectedWorktreesByRepo(state),
      selectFolderWorkspaces(state)
    ]
    if (sameValues(next, lists)) {
      return
    }
    lists = next
    let relisted = false
    for (const key of purged) {
      const isDrawn = groupsByWorktree[key] !== undefined
      if (isDrawn || state.getKnownWorktreeById(key, hostId)) {
        purged.delete(key)
        relisted ||= !isDrawn
      }
    }
    if (relisted) {
      void flushTexts().then(() =>
        resyncLayoutFrames(environmentId, 'a purged workspace is listed again')
      )
    }
  }
}
