import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { dispatchWindowDropClaims, dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import { useAppStore } from '@/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

export function dropProjectOutsideWindow(event: PointerEvent, repo: Repo): boolean {
  return dropOutsideWindow(event, (target, point) =>
    dispatchWindowDropClaims(
      [{ kind: 'project', hostId: getRepoExecutionHostId(repo), repoId: repo.id }],
      target,
      point
    )
  )
}

export function dropWorkspacesOutsideWindow(
  event: PointerEvent,
  copies: DraggedWorktreeCopies
): boolean {
  return dropOutsideWindow(event, (target, point) => {
    const rows = dropWriteRows(useAppStore.getState(), copies)
    const claims: WorkspaceWindowClaim[] = []
    for (const copy of copies) {
      const row = rows.status(copy.id).find((candidate) => candidate.hostId === copy.hostId)
      if (!row || row.isArchived) {
        return
      }
      const hostId = row.hostId ?? LOCAL_EXECUTION_HOST_ID
      if (
        readHostBots(hostId).some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === row.id)
      ) {
        return
      }
      claims.push({
        kind: 'workspace',
        hostId,
        workspaceKey: row.id,
        ...(row.instanceId ? { instanceId: row.instanceId } : {})
      })
    }
    return dispatchWindowDropClaims(claims, target, point)
  })
}
