import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItems,
  currentWindowKey,
  getWindowMoveDestinations,
  releaseWindowItems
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
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WindowDropPoint } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

function moveClaims(
  claims: (ProjectWindowClaim | WorkspaceWindowClaim)[],
  target: string | null,
  dropPoint: WindowDropPoint
) {
  if (!claims.length) {
    return
  }
  for (const claim of claims) {
    const resolved = getWindowMoveDestinations(claim)
    if (!resolved) {
      return
    }
    if (resolved.currentOwnerWindowKey !== currentWindowKey()) {
      return claim.kind === 'workspace' ? Promise.resolve(false) : undefined
    }
    if (
      target === null
        ? !resolved.canOpenInNewWindow
        : !resolved.destinations.some(({ windowKey }) => windowKey === target)
    ) {
      return
    }
  }
  return target === null
    ? claimWindowItems(claims, 'new-window', { dropPoint })
    : releaseWindowItems(claims)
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
