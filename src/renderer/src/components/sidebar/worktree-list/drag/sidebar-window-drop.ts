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
import {
  currentWindowKey,
  isMainWindow,
  ownerWindowKeyOfProject
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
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
import { captureWorkspaceSelection } from '@/lib/workspace/ownership/active-workspace-host'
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
import { buildDesktopWorkspaceRowFactReader } from '@/lib/workspace/sidebar-visibility/desktop-workspace-row-facts'
import { buildVisibleWorktreeOptionsFromState } from '@/lib/workspace/sidebar-visibility/visible-worktree-options-from-state'
import { dropWriteRows, type DraggedWorktreeCopies } from './dragged-worktree-copies'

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

export function dropWorkspacesOutsideWindow(
  event: PointerEvent,
  copies: DraggedWorktreeCopies
): false | WindowDrop {
  return dropOutsideWindow(event, (target, point, deadline) =>
    dispatchWindowDropClaims(buildWorkspaceDrop(copies).items, target, point, { deadline })
  )
}

/** What a header still has in this window, filtered rows too. As in a project claim, a nested
 *  workspace goes where its topmost parent here goes; a window holds only one project claim. */
function headerRows(underHeader: (root: Worktree) => boolean): Worktree[] {
  const state = useAppStore.getState()
  const statuses = readRuntimeStatuses()
  const rows = new Map(
    [
      ...buildRowsByHostIdentity(selectWorktreesByRepo(state), selectFolderWorkspaces(state))
    ].filter(([, { id, hostId }]) => getWorkspaceMarkerWindowKey(id, hostId) === null)
  )
  const parents = getSidebarLineageParentsByIdentity(
    state.worktreeLineageById,
    rows,
    selectSidebarLineageParentIdentities(state, statuses)
  )
  const roots = resolveLineageRootsFromParents(rows, parents)
  const botListed = readBotHiddenWorktreeIdentities(
    { ...state, hideBotCreatedWorkspaces: true },
    statuses
  )
  const copies = [...rows].flatMap(([identity, row]) => {
    const workspace = rowWorkspaceIdentity(row)
    const root = workspace && roots.get(workspace)
    return root && underHeader(root) && !row.isArchived && !botListed.has(identity) ? [row] : []
  })
  const { isSleeping } = buildDesktopWorkspaceRowFactReader({
    ...buildVisibleWorktreeOptionsFromState(state, statuses, getIndexedRepoMap(state.repos)),
    // They are all in this window, so none is taken as another window's.
    windowOwnership: undefined
  })
  // A new window opens the first one, which would wake it.
  return copies.sort((a, b) => Number(isSleeping(a)) - Number(isSleeping(b)))
}

function buildHeaderRowsDrop(
  underHeader: (root: Worktree) => boolean,
  name: string | undefined
): WindowDropPayload | null {
  const items = buildRowsDrop(headerRows(underHeader), (row) => row).items.filter(
    ({ availability }) => !availability?.isBotHome
  )
  return items.length > 0 ? { items, label: windowDropLabel(1, 'items', name) } : null
}

/** Main and a window made from the project move all of it; another window moves what it has of it. */
function buildProjectDrop(repo: Repo): WindowDropPayload | null {
  const hostId = getRepoExecutionHostId(repo)
  if (isMainWindow() || ownerWindowKeyOfProject(hostId, repo.id) === currentWindowKey()) {
    return {
      items: [{ claim: { kind: 'project', hostId, repoId: repo.id } }],
      label: windowDropLabel(1, 'items', repo.displayName)
    }
  }
  const project = projectIdentityOf(hostId, repo.id)
  return buildHeaderRowsDrop(
    (root) => projectIdentityOf(root.hostId ?? LOCAL_EXECUTION_HOST_ID, root.repoId) === project,
    repo.displayName
  )
}

function buildProjectGroupDrop(groupId: string): WindowDropPayload | null {
  const state = useAppStore.getState()
  const groupIds = getProjectGroupSubtreeIds(state.projectGroups, groupId)
  const projects = new Set(
    state.repos
      .filter((repo) => groupIds.has(repo.projectGroupId ?? '') && !isRepoHidden(repo))
      .map((repo) => projectIdentityOf(getRepoExecutionHostId(repo), repo.id))
  )
  const inGroup = ({ hostId = LOCAL_EXECUTION_HOST_ID, repoId }: Worktree): boolean =>
    groupIds.has(projectGroupIdFromRepoId(repoId) ?? '') ||
    projects.has(projectIdentityOf(hostId, repoId))
  return buildHeaderRowsDrop(inGroup, state.projectGroups.find(({ id }) => id === groupId)?.name)
}

function headerWindowDrop<Header>(build: (header: Header) => WindowDropPayload | null) {
  return {
    getWindowDropSource: (header: Header): WindowDropHighlightSource => {
      const state = useAppStore.getState()
      return {
        deps: [
          header,
          state.projectGroups,
          state.repos,
          selectBotsListed(state),
          // Changes with every kind of parent record.
          selectSidebarChildrenByParentIdentity(state, readRuntimeStatuses()),
          getWindowOwnershipIndex(),
          ...workspaceDropDeps(state)
        ],
        build: () => build(header)
      }
    },
    onWindowDrop: (event: PointerEvent, header: Header) =>
      dropOutsideWindow(event, (target, point, deadline) => {
        const items = build(header)?.items ?? []
        const front = captureWorkspaceSelection(useAppStore.getState())
        const select = items.some(
          ({ claim }) =>
            claim.kind === 'project' ||
            (claim.kind === 'workspace' &&
              claim.workspaceKey === front.worktreeId &&
              claim.hostId === (front.executionHostId ?? LOCAL_EXECUTION_HOST_ID))
        )
        return dispatchWindowDropClaims(items, target, point, { deadline, select })
      })
  }
}

export const projectWindowDrop = headerWindowDrop(buildProjectDrop)
export const projectGroupWindowDrop = headerWindowDrop(buildProjectGroupDrop)
