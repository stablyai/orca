import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { readBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  windowDropLabel,
  type WindowDropHighlightSource,
  type WindowDropPayload
} from '@/lib/workspace/ownership/window-drop'
import {
  getWindowOwnershipIndex,
  getWorkspaceMarkerWindowKey
} from '@/lib/workspace/ownership/window-ownership-index'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/use-bot-listed-worktree-identities'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import {
  getFolderWorkspaceWorktree,
  projectGroupIdFromRepoId
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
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

export function dropProjectOutsideWindow(event: PointerEvent, repo: Repo): false | WindowDrop {
  return dropOutsideWindow(event, (target, point, deadline) =>
    dispatchWindowDropClaims(buildProjectDropItems(repo), target, point, { deadline })
  )
}

export function dropWorkspacesOutsideWindow(
  event: PointerEvent,
  copies: DraggedWorktreeCopies
): false | WindowDrop {
  return dropOutsideWindow(event, (target, point, deadline) =>
    dispatchWindowDropClaims(buildWorkspaceDrop(copies).items, target, point, { deadline })
  )
}

/** What a group still has in this window, filtered rows too. A window holds only one project claim. */
function projectGroupCopies(groupId: string): DraggedWorktreeCopies {
  const state = useAppStore.getState()
  const statuses = readRuntimeStatuses()
  const groupIds = new Set([groupId])
  // A set also visits what is added on the way, so nested groups follow and a cycle ends.
  for (const id of groupIds) {
    for (const group of state.projectGroups) {
      if (group.parentGroupId === id) {
        groupIds.add(group.id)
      }
    }
  }
  const projects = new Set(
    state.repos
      .filter((repo) => groupIds.has(repo.projectGroupId ?? '') && !isRepoHidden(repo))
      .map((repo) => `${getRepoExecutionHostId(repo)}|${repo.id}`)
  )
  const childrenByParent = selectSidebarChildrenByParentIdentity(state, statuses)
  const nested = new Set([...childrenByParent.values()].flat().map(getWorktreeHostIdentity))
  const botListed = readBotHiddenWorktreeIdentities(state, statuses)
  const copies: Worktree[] = []
  const take = (row: Worktree): void => {
    const identity = getWorktreeHostIdentity(row)
    const elsewhere = getWorkspaceMarkerWindowKey(row.id, row.hostId) !== null
    if (!row.isArchived && !elsewhere && !botListed.has(identity)) {
      copies.push(row)
    }
    childrenByParent.get(identity)?.forEach(take)
  }
  for (const row of [
    ...getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    ...selectFolderWorkspaces(state).map((folder) => getFolderWorkspaceWorktree(folder))
  ]) {
    const inGroup =
      groupIds.has(projectGroupIdFromRepoId(row.repoId) ?? '') ||
      projects.has(`${row.hostId ?? LOCAL_EXECUTION_HOST_ID}|${row.repoId}`)
    // As in a project window, a nested workspace goes where its topmost parent goes.
    if (inGroup && !nested.has(getWorktreeHostIdentity(row))) {
      take(row)
    }
  }
  return copies
}

function buildProjectGroupDrop(groupId: string): WindowDropPayload | null {
  const items = buildWorkspaceDrop(projectGroupCopies(groupId)).items.filter(
    ({ availability }) => !availability?.isBotHome
  )
  const group = useAppStore.getState().projectGroups.find(({ id }) => id === groupId)
  return items.length > 0 ? { items, label: windowDropLabel(1, 'items', group?.name) } : null
}

export const projectGroupWindowDrop = {
  getWindowDropSource: (groupId: string): WindowDropHighlightSource => {
    const state = useAppStore.getState()
    const rows = [selectWorktreesByRepo(state), selectFolderWorkspaces(state), readBots()]
    return {
      deps: [groupId, state.projectGroups, state.repos, ...rows, getWindowOwnershipIndex()],
      build: () => buildProjectGroupDrop(groupId)
    }
  },
  onWindowDrop: (event: PointerEvent, groupId: string) =>
    dropOutsideWindow(event, (target, point, deadline) => {
      const items = buildProjectGroupDrop(groupId)?.items ?? []
      return dispatchWindowDropClaims(items, target, point, { deadline })
    })
}
