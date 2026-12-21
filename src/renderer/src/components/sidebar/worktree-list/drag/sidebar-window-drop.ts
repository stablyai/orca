import { readBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  windowDropLabel,
  type WindowDropHighlightSource
} from '@/lib/workspace/ownership/window-drop'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

function buildProjectDropItems(repo: Repo): readonly WindowDropHighlightItem[] {
  return [{ claim: { kind: 'project', hostId: getRepoExecutionHostId(repo), repoId: repo.id } }]
}

export function projectDropHighlightSource(repo: Repo): WindowDropHighlightSource {
  return {
    deps: [repo],
    build: () => buildProjectDropItems(repo),
    label: () => windowDropLabel([repo.displayName], 'items')
  }
}

export function workspaceDropHighlightSource(
  copies: DraggedWorktreeCopies
): WindowDropHighlightSource {
  const state = useAppStore.getState()
  return {
    deps: [copies, selectWorktreesByRepo(state), selectFolderWorkspaces(state), readBots()],
    build: () => buildWorkspaceDropItems(copies),
    label: () => windowDropLabel(workspaceDropNames(copies), 'workspaces')
  }
}

function workspaceDropNames(copies: DraggedWorktreeCopies): readonly string[] {
  const rows = dropWriteRows(useAppStore.getState(), copies)
  return copies.map(
    (copy) =>
      rows.status(copy.id).find((candidate) => candidate.hostId === copy.hostId)?.displayName ?? ''
  )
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
    dispatchWindowDropClaims(buildProjectDropItems(repo), target, point)
  )
}

export function dropWorkspacesOutsideWindow(
  event: PointerEvent,
  copies: DraggedWorktreeCopies
): boolean {
  return dropOutsideWindow(event, (target, point) =>
    dispatchWindowDropClaims(buildWorkspaceDropItems(copies), target, point)
  )
}
