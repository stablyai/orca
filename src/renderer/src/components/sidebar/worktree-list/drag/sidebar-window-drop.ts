import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { readBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  windowDropLabel,
  type WindowDropHighlightSource,
  type WindowDropPayload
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
    build: () => ({
      items: buildProjectDropItems(repo),
      label: windowDropLabel(1, 'items', repo.displayName)
    })
  }
}

export function workspaceDropHighlightSource(
  copies: DraggedWorktreeCopies
): WindowDropHighlightSource {
  const state = useAppStore.getState()
  return {
    deps: [copies, selectWorktreesByRepo(state), selectFolderWorkspaces(state), readBots()],
    build: () => buildWorkspaceDrop(copies)
  }
}

function buildWorkspaceDrop(copies: DraggedWorktreeCopies): WindowDropPayload {
  const rows = dropWriteRows(useAppStore.getState(), copies)
  const items: WindowDropHighlightItem[] = []
  let firstName: string | undefined
  for (const copy of copies) {
    const row = rows.status(copy.id).find((candidate) => candidate.hostId === copy.hostId)
    firstName ??= row?.displayName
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
  return { items, label: windowDropLabel(items.length, 'workspaces', firstName) }
}

export function dropProjectOutsideWindow(event: PointerEvent, repo: Repo): boolean {
  const drop = dropOutsideWindow(event, (target, point) =>
    dispatchWindowDropClaims(buildProjectDropItems(repo), target, point)
  )
  return drop !== false
}

export function dropWorkspacesOutsideWindow(
  event: PointerEvent,
  copies: DraggedWorktreeCopies
): false | WindowDrop {
  return dropOutsideWindow(event, (target, point, deadline) =>
    dispatchWindowDropClaims(buildWorkspaceDrop(copies).items, target, point, { deadline })
  )
}
