import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { dispatchWindowDropClaims, dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import { useAppStore } from '@/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

export function buildProjectDropItems(repo: Repo): readonly WindowDropHighlightItem[] {
  return [{ claim: { kind: 'project', hostId: getRepoExecutionHostId(repo), repoId: repo.id } }]
}

export function buildWorkspaceDropItems(
  copies: DraggedWorktreeCopies
): readonly WindowDropHighlightItem[] {
  const rows = dropWriteRows(useAppStore.getState(), copies)
  const items: WindowDropHighlightItem[] = []
  for (const copy of copies) {
    const row = rows.status(copy.id).find((candidate) => candidate.hostId === copy.hostId)
    const hostId = row?.hostId ?? copy.hostId ?? LOCAL_EXECUTION_HOST_ID
    const workspaceKey = row?.id ?? copy.id
    const isBotHome = readHostBots(hostId).some(
      (bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceKey
    )
    const claim: WorkspaceWindowClaim = {
      kind: 'workspace',
      hostId,
      workspaceKey,
      ...(row?.instanceId ? { instanceId: row.instanceId } : {})
    }
    items.push({
      claim,
      availability: {
        available: Boolean(row && !row.isArchived),
        ...(isBotHome ? { isBotHome: true } : {})
      }
    })
  }
  return items
}

export function dropProjectOutsideWindow(event: PointerEvent, repo: Repo): boolean {
  return dropOutsideWindow(event, (target, point) =>
    dispatchWindowDropClaims(
      buildProjectDropItems(repo).map((item) => item.claim),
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
    const items = buildWorkspaceDropItems(copies)
    const availabilityByClaim = new Map(items.map((item) => [item.claim, item.availability]))
    return dispatchWindowDropClaims(
      items.map((item) => item.claim),
      target,
      point,
      {
        planOptions: (claim) => availabilityByClaim.get(claim) ?? {}
      }
    )
  })
}
