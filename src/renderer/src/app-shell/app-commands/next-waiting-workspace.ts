import { toast } from 'sonner'
import { collectLineageSlotTargets } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-rollup'
import { openSlotTarget } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-targets'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createFolderProjectGroupLookup } from '#shared/folder-workspaces/folder-project-group-lookup'
import { getFolderWorkspaceExecutionHostIdForRows } from '#shared/sidebar-list/hosts/host-filtering'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'

/** Catalog order is stable when opening a workspace changes the sidebar's recent sort. */
export function goToNextWaitingWorkspace(state: AppState): void {
  const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const activeHost = state.activeWorkspaceExecutionHostId
  const candidates = new Set<HostScopedWorktreeKey>()
  let start = 0
  let anchored = false
  const visit = (id: string, host: ExecutionHostId): void => {
    if (state.agentStatusByPaneKey.projection.list(id).length > 0) {
      candidates.add(composeWorktreeHostIdentity(host, id))
    }
    // Start after this row even if it has no agents. Check its other panes last.
    if (!anchored && id === activeId && (!activeHost || host === activeHost)) {
      start = candidates.size
      anchored = true
    }
  }
  const byRepo = selectWorktreesByRepo(state)
  for (const repo of state.repos) {
    for (const worktree of byRepo[repo.id] ?? []) {
      if (!worktree.isArchived) {
        visit(worktree.id, getWorktreeExecutionHostId(worktree, repo))
      }
    }
  }
  const groupOf = createFolderProjectGroupLookup(state.projectGroups)
  for (const folder of selectFolderWorkspaces(state)) {
    if (!folder.isArchived) {
      visit(
        folderWorkspaceKey(folder.id),
        getFolderWorkspaceExecutionHostIdForRows({
          folderWorkspace: folder,
          projectGroup: groupOf(folder),
          defaultHostId: LOCAL_EXECUTION_HOST_ID
        })
      )
    }
  }
  const ordered = [...candidates]
  for (let i = 0; i < ordered.length; i++) {
    const identity = ordered[(start + i) % ordered.length]!
    const waiting = collectLineageSlotTargets(state, [identity]).find(
      (target) => target.kind === 'needs'
    )
    if (waiting) {
      openSlotTarget(waiting)
      return
    }
  }
  toast.info(translate('workspaces.noneWaitingForInput', 'No workspace is waiting for input.'))
}
