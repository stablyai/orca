import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { readBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import {
  dispatchWindowDropClaims,
  dropOutsideWindow,
  type WindowDropHighlightSource,
  type WindowDropPayload
} from '@/lib/workspace/ownership/window-drop'
import { windowDropLabel } from '@/lib/workspace/ownership/window-drop-label'
import {
  getWindowOwnershipIndex,
  getWorkspaceMarkerWindowKey
} from '@/lib/workspace/ownership/window-ownership-index'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/use-bot-listed-worktree-identities'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { buildRowsByHostIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-records'
import {
  selectSidebarChildrenByParentIdentity,
  selectSidebarLineageParentIdentities
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  projectIdentityOf,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type { WindowDropHighlightItem } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getProjectGroupSubtreeIds } from '../../../../../../shared/project/groups/project-groups'
import { getSidebarLineageParentsByIdentity } from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { rowWorkspaceIdentity } from '../../../../../../shared/window-ownership/lineage-cycle-anchors'
import { resolveLineageRootsFromParents } from '../../../../../../shared/window-ownership/project-membership-roots'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { buildDesktopWorkspaceRowFactReader } from '../listing/desktop-workspace-row-facts'
import { buildVisibleWorktreeOptionsFromState } from '../listing/visible-worktree-options-from-state'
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

function workspaceDropDeps(state: AppState): readonly unknown[] {
  return [selectWorktreesByRepo(state), selectFolderWorkspaces(state), readBots()]
}

export function workspaceDropHighlightSource(
  copies: DraggedWorktreeCopies
): WindowDropHighlightSource {
  return {
    deps: [copies, ...workspaceDropDeps(useAppStore.getState())],
    build: () => buildWorkspaceDrop(copies)
  }
}

function buildWorkspaceDrop(copies: DraggedWorktreeCopies): WindowDropPayload {
  const rows = dropWriteRows(useAppStore.getState(), copies)
  return buildRowsDrop(copies, ({ id, hostId }) =>
    rows.status(id).find((candidate) => candidate.hostId === hostId)
  )
}

/** Nested ones are sent too: main knows which of them follow a parent in the same move. */
function buildRowsDrop<Copy extends DraggedWorktreeCopies[number]>(
  copies: readonly Copy[],
  rowOf: (copy: Copy) => Worktree | undefined
): WindowDropPayload {
  const items: WindowDropHighlightItem[] = []
  let firstName: string | undefined
  for (const copy of copies) {
    const row = rowOf(copy)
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
  return { items, label: windowDropLabel(copies.length, 'workspaces', firstName) }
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

/** What a group still has in this window, filtered rows too. As in a project claim, a nested
 *  workspace goes where its topmost parent goes; a window holds only one project claim. */
function projectGroupRows(groupId: string): Worktree[] {
  const state = useAppStore.getState()
  const statuses = readRuntimeStatuses()
  const rows = buildRowsByHostIdentity(selectWorktreesByRepo(state), selectFolderWorkspaces(state))
  const parents = getSidebarLineageParentsByIdentity(
    state.worktreeLineageById,
    rows,
    selectSidebarLineageParentIdentities(state, statuses)
  )
  const groupIds = getProjectGroupSubtreeIds(state.projectGroups, groupId)
  const projects = new Set(
    state.repos
      .filter((repo) => groupIds.has(repo.projectGroupId ?? '') && !isRepoHidden(repo))
      .map((repo) => projectIdentityOf(getRepoExecutionHostId(repo), repo.id))
  )
  const inGroup = ({ hostId = LOCAL_EXECUTION_HOST_ID, repoId }: Worktree): boolean =>
    groupIds.has(projectGroupIdFromRepoId(repoId) ?? '') ||
    projects.has(projectIdentityOf(hostId, repoId))
  const roots = resolveLineageRootsFromParents(rows, parents)
  const botListed = readBotHiddenWorktreeIdentities(
    { ...state, hideBotCreatedWorkspaces: true },
    statuses
  )
  const copies = [...rows].flatMap(([identity, row]) => {
    const workspace = rowWorkspaceIdentity(row)
    const root = workspace && roots.get(workspace)
    const elsewhere = getWorkspaceMarkerWindowKey(row.id, row.hostId) !== null
    return root && inGroup(root) && !row.isArchived && !elsewhere && !botListed.has(identity)
      ? [row]
      : []
  })
  const { isSleeping } = buildDesktopWorkspaceRowFactReader({
    ...buildVisibleWorktreeOptionsFromState(state, statuses, getIndexedRepoMap(state.repos)),
    // They are all in this window, so none is taken as another window's.
    windowOwnership: undefined
  })
  // A new window opens the first one, which would wake it.
  return copies.sort((a, b) => Number(isSleeping(a)) - Number(isSleeping(b)))
}

function buildProjectGroupDrop(groupId: string): WindowDropPayload | null {
  const items = buildRowsDrop(projectGroupRows(groupId), (row) => row).items.filter(
    ({ availability }) => !availability?.isBotHome
  )
  const group = useAppStore.getState().projectGroups.find(({ id }) => id === groupId)
  return items.length > 0 ? { items, label: windowDropLabel(1, 'items', group?.name) } : null
}

export const projectGroupWindowDrop = {
  getWindowDropSource: (groupId: string): WindowDropHighlightSource => {
    const state = useAppStore.getState()
    return {
      deps: [
        groupId,
        state.projectGroups,
        state.repos,
        selectBotsListed(state),
        // Changes with every kind of parent record.
        selectSidebarChildrenByParentIdentity(state, readRuntimeStatuses()),
        getWindowOwnershipIndex(),
        ...workspaceDropDeps(state)
      ],
      build: () => buildProjectGroupDrop(groupId)
    }
  },
  onWindowDrop: (event: PointerEvent, groupId: string) =>
    dropOutsideWindow(event, (target, point, deadline) => {
      const items = buildProjectGroupDrop(groupId)?.items ?? []
      return dispatchWindowDropClaims(items, target, point, { deadline, select: false })
    })
}
