import type { ProfileSaveDomains } from '../profile-save-domains'
import { WORKSPACE_SESSION_DOMAINS } from '../workspace-session-domains'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type {
  ProjectGroup,
  ProjectGroupMutation,
  ProjectGroupParentMove,
  ProjectGroupUpdate
} from '../../../shared/project/groups/project-group-types'
import {
  createProjectGroup,
  getProjectGroupSubtreeIds,
  normalizeProjectGroupName
} from '../../../shared/project/groups/project-groups'
import { getNextRootProjectOrder } from '../../../shared/sidebar-list/sections/root-project-order'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../shared/repository/repo-host-identity'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { removeWorkspaceSessionOwnersEverywhere } from '../restoring-sessions/session-owner-removal'
import { migrateFolderWorkspaceToWorktreeMeta } from '../loading-store/profile-loading/folder-workspace-to-worktree-migration'

export type ProjectGroupMutationOperations = {
  state: PersistedState
  scheduleSave: (domains: ProfileSaveDomains) => void
  removeWorkspaceLineageForRemovedFolder: (folderWorkspaceId: string) => void
  pruneMobileClientTabSelections: (matchesWorktreeId: (worktreeId: string) => boolean) => void
}

const projectGroupIndexes = new WeakMap<
  readonly ProjectGroup[],
  { length: number; byId: Map<string, ProjectGroup> }
>()

export class ProjectGroupPersistenceOperations {
  constructor(private readonly operations: ProjectGroupMutationOperations) {}

  private get state(): PersistedState {
    return this.operations.state
  }

  private scheduleSave(domains: ProfileSaveDomains): void {
    this.operations.scheduleSave(domains)
  }

  private removeWorkspaceLineageForRemovedFolder(folderWorkspaceId: string): void {
    this.operations.removeWorkspaceLineageForRemovedFolder(folderWorkspaceId)
  }

  private pruneMobileClientTabSelections(matchesWorktreeId: (worktreeId: string) => boolean): void {
    this.operations.pruneMobileClientTabSelections(matchesWorktreeId)
  }

  /** One group by id, without copying and sorting the whole list. */
  getProjectGroup(id: string): ProjectGroup | undefined {
    const groups = this.state.projectGroups
    if (!groups) {
      return undefined
    }
    // Rebuilt when the list is replaced or appended to in place; renames edit the indexed objects.
    let index = projectGroupIndexes.get(groups)
    if (!index || index.length !== groups.length) {
      index = { length: groups.length, byId: new Map(groups.map((group) => [group.id, group])) }
      projectGroupIndexes.set(groups, index)
    }
    return index.byId.get(id)
  }

  getProjectGroups(): ProjectGroup[] {
    return [...(this.state.projectGroups ?? [])].sort(
      (left, right) => left.tabOrder - right.tabOrder || left.name.localeCompare(right.name)
    )
  }

  createProjectGroup(input: {
    name: string
    parentPath?: string | null
    connectionId?: string | null
    parentGroupId?: string | null
    createdFrom: ProjectGroup['createdFrom']
  }): ProjectGroup {
    let maxOrder = -1
    // Large persisted lists can exceed spread argument limits.
    for (const existingGroup of this.state.projectGroups ?? []) {
      maxOrder = Math.max(maxOrder, existingGroup.tabOrder)
    }
    const group = createProjectGroup({
      ...input,
      tabOrder: maxOrder + 1
    })
    const rootProjectOrder = !group.parentGroupId
      ? getNextRootProjectOrder(this.state.repos, this.state.projectGroups ?? [])
      : undefined
    if (rootProjectOrder !== undefined) {
      group.rootProjectOrder = rootProjectOrder
    }
    this.state.projectGroups = [...(this.state.projectGroups ?? []), group]
    this.scheduleSave(['projectGroups'])
    return group
  }

  updateProjectGroup(groupId: string, updates: ProjectGroupUpdate): ProjectGroup | null {
    const group = (this.state.projectGroups ?? []).find((entry) => entry.id === groupId)
    if (!group) {
      return null
    }
    this.applyGroupUpdate(group, updates)
    this.scheduleSave(['projectGroups'])
    return group
  }

  updateProjectGroups(mutations: readonly ProjectGroupMutation[]): ProjectGroup[] | null {
    const byId = new Map((this.state.projectGroups ?? []).map((group) => [group.id, group]))
    if (mutations.some(({ groupId }) => !byId.has(groupId))) {
      return null
    }
    const updated = mutations.map(({ groupId, updates }) => {
      const group = byId.get(groupId)!
      this.applyGroupUpdate(group, updates)
      return group
    })
    if (updated.length > 0) {
      this.scheduleSave(['projectGroups'])
    }
    return updated
  }

  /** Moves groups under other groups, or to the top level, in order; skips unknown groups and moves that would form a cycle. */
  setProjectGroupParents(moves: readonly ProjectGroupParentMove[]): ProjectGroup[] {
    const byId = new Map((this.state.projectGroups ?? []).map((group) => [group.id, group]))
    const moved: ProjectGroup[] = []
    for (const { groupId, parentGroupId } of moves) {
      const group = byId.get(groupId)
      if (
        !group ||
        group.parentGroupId === parentGroupId ||
        (parentGroupId !== null && !byId.has(parentGroupId))
      ) {
        continue
      }
      // A cycle exists if the group is the new parent or one of its ancestors.
      const visited = new Set<string>()
      let ancestor = parentGroupId === null ? undefined : byId.get(parentGroupId)
      while (ancestor && ancestor.id !== groupId && !visited.has(ancestor.id)) {
        visited.add(ancestor.id)
        ancestor = ancestor.parentGroupId ? byId.get(ancestor.parentGroupId) : undefined
      }
      if (ancestor?.id === groupId) {
        continue
      }
      if (parentGroupId === null) {
        // Ranked before the parent changes, so the group lands after the existing top-level rows.
        const rootProjectOrder = getNextRootProjectOrder(
          this.state.repos,
          this.state.projectGroups ?? []
        )
        if (rootProjectOrder === undefined) {
          // Unranked top-level groups sort by tabOrder alone, so last means past every other group.
          delete group.rootProjectOrder
          let maxOrder = -1
          for (const other of this.state.projectGroups ?? []) {
            if (other !== group) {
              maxOrder = Math.max(maxOrder, other.tabOrder)
            }
          }
          group.tabOrder = maxOrder + 1
        } else {
          group.rootProjectOrder = rootProjectOrder
        }
      }
      group.parentGroupId = parentGroupId
      group.updatedAt = Date.now()
      moved.push(group)
    }
    if (moved.length > 0) {
      this.scheduleSave(['projectGroups'])
    }
    return moved
  }

  private applyGroupUpdate(group: ProjectGroup, updates: ProjectGroupUpdate): void {
    if (updates.name !== undefined) {
      group.name = normalizeProjectGroupName(updates.name, group.name)
    }
    if (updates.isCollapsed !== undefined) {
      group.isCollapsed = updates.isCollapsed
    }
    if (updates.tabOrder !== undefined && Number.isFinite(updates.tabOrder)) {
      group.tabOrder = updates.tabOrder
    }
    if (updates.rootProjectOrder === null) {
      delete group.rootProjectOrder
    } else if (
      updates.rootProjectOrder !== undefined &&
      Number.isFinite(updates.rootProjectOrder)
    ) {
      group.rootProjectOrder = updates.rootProjectOrder
    }
    if (updates.color !== undefined) {
      group.color = typeof updates.color === 'string' ? updates.color : null
    }
    if (updates.hookSettings !== undefined) {
      group.hookSettings = updates.hookSettings
    }
    group.updatedAt = Date.now()
  }

  deleteProjectGroup(groupId: string): boolean {
    const existingGroups = this.state.projectGroups ?? []
    const before = existingGroups.length
    const deletedGroupIds = getProjectGroupSubtreeIds(existingGroups, groupId)
    this.state.projectGroups = existingGroups.filter((group) => !deletedGroupIds.has(group.id))
    if ((this.state.projectGroups?.length ?? 0) === before) {
      return false
    }
    // Sidebar grouping does not own repos; ungroup them rather than delete them.
    this.state.repos = this.state.repos.map((repo) =>
      repo.projectGroupId && deletedGroupIds.has(repo.projectGroupId)
        ? { ...repo, projectGroupId: null }
        : repo
    )
    const repoByHostIdentity = new Map(
      this.state.repos.map((repo) => [getRepoHostIdentity(repo), repo])
    )
    const removedFolderWorkspaceKeys = new Set<string>()
    const retainedFolderWorkspaces: NonNullable<PersistedState['folderWorkspaces']> = []
    let migratedProjectWorkspaces = false
    for (const workspace of this.state.folderWorkspaces ?? []) {
      if (!deletedGroupIds.has(workspace.projectGroupId)) {
        retainedFolderWorkspaces.push(workspace)
        continue
      }
      if (workspace.projectId) {
        const workspaceHostId = getFolderWorkspaceHostId(workspace, existingGroups)
        const matchingSetups = (this.state.projectHostSetups ?? []).filter(
          (entry) => entry.projectId === workspace.projectId
        )
        const setup = matchingSetups.find((entry) =>
          repoByHostIdentity.has(getRepoHostIdentityForParts(entry.repoId, workspaceHostId))
        )
        const anchorRepo = setup
          ? repoByHostIdentity.get(getRepoHostIdentityForParts(setup.repoId, workspaceHostId))
          : undefined
        if (anchorRepo) {
          migrateFolderWorkspaceToWorktreeMeta({
            state: this.state,
            workspace,
            anchorRepo,
            projectId: workspace.projectId,
            setupId: setup?.id
          })
          migratedProjectWorkspaces = true
          continue
        }
        retainedFolderWorkspaces.push({ ...workspace, projectGroupId: '' })
        continue
      }
      removedFolderWorkspaceKeys.add(folderWorkspaceKey(workspace.id))
      this.removeWorkspaceLineageForRemovedFolder(workspace.id)
    }
    // Remove all partition copies or folder layouts could resurrect on load.
    removeWorkspaceSessionOwnersEverywhere(this.state, removedFolderWorkspaceKeys)
    this.state.folderWorkspaces = retainedFolderWorkspaces
    this.pruneMobileClientTabSelections((worktreeId) => removedFolderWorkspaceKeys.has(worktreeId))
    this.scheduleSave([
      'projectGroups',
      'repos',
      'folderWorkspaces',
      ...(migratedProjectWorkspaces ? (['worktreeMeta', 'worktreeLineageById'] as const) : []),
      'workspaceLineageByChildKey',
      'crossStoreLineageByChildKey',
      ...WORKSPACE_SESSION_DOMAINS,
      'mobileClientTabSelectionsByDeviceId'
    ])
    return true
  }
}
