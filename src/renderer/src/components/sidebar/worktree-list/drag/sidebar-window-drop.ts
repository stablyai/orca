import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItems,
  currentWindowKey,
  planWindowMoveFromSnapshot,
  releaseWindowItemsToTarget,
  releaseWindowItemToTarget
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  ProjectWindowClaim,
  WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type {
  WindowDropPoint,
  WindowMoveAction
} from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

function moveClaims(
  claims: (ProjectWindowClaim | WorkspaceWindowClaim)[],
  target: string | null,
  dropPoint: WindowDropPoint
) {
  if (!claims.length) {
    return
  }
  const sourceWindowKey = currentWindowKey()
  const planned: WindowMoveAction[] = []
  for (const claim of claims) {
    const action = planWindowMoveFromSnapshot(claim, target, { sourceWindowKey })
    if (action.action === 'refuse') {
      if (action.reason === 'not_owned_by_source') {
        return claim.kind === 'workspace' ? Promise.resolve(false) : undefined
      }
      if (
        target !== null &&
        (action.reason === 'incompatible_target' || action.reason === 'unavailable')
      ) {
        return Promise.resolve(false)
      }
      return
    }
    planned.push(action)
  }

  if (target === null) {
    return claimWindowItems(claims, 'new-window', { dropPoint, sourceWindowKey })
  }
  if (planned.every((action) => action.action === 'release')) {
    if (claims.length === 1 && planned[0].action === 'release') {
      return releaseWindowItemToTarget(planned[0].releaseWindowKey, claims[0], {
        targetWindowKey: target,
        sourceWindowKey: planned[0].releaseWindowKey
      })
    }
    return releaseWindowItemsToTarget(claims, { targetWindowKey: target, sourceWindowKey })
  }
  return claimWindowItems(claims, { windowKey: target }, { dropPoint, sourceWindowKey })
}

export function dropProjectOutsideWindow(event: PointerEvent, repo: Repo): boolean {
  return dropOutsideWindow(event, (target, point) =>
    moveClaims(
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
    return moveClaims(claims, target, point)
  })
}
