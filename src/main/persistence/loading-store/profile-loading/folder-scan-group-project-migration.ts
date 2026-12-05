import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type {
  Project,
  ProjectHostSetup,
  ProjectMember
} from '../../../../shared/project/project-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../shared/repository/appearance/repo-badge-color'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { getProjectGroupSubtreeIds } from '../../../../shared/project/groups/project-groups'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'

export type FolderScanGroupMigrationState = Pick<
  PersistedState,
  'repos' | 'projects' | 'projectHostSetups' | 'projectGroups' | 'folderWorkspaces'
>

export type FolderScanGroupUpgradeResult = {
  upgraded: boolean
  projectId?: string
  repoId?: string
}

/**
 * Returns true if the folder-scan group has user-authored setup/archive hooks
 * either in persisted hookSettings or in `<parentPath>/orca.yaml`.
 */
export function folderScanGroupHasCustomHooks(group: ProjectGroup): boolean {
  const inlineSetup = group.hookSettings?.scripts?.setup?.trim()
  const inlineArchive = group.hookSettings?.scripts?.archive?.trim()
  if (inlineSetup || inlineArchive) {
    return true
  }
  if (!group.parentPath || group.connectionId) {
    return false
  }
  try {
    const yamlPath = path.join(group.parentPath, 'orca.yaml')
    if (!fs.existsSync(yamlPath)) {
      return false
    }
    const parsed = parseOrcaYaml(fs.readFileSync(yamlPath, 'utf8'))
    return Boolean(parsed?.scripts?.setup?.trim() || parsed?.scripts?.archive?.trim())
  } catch {
    return false
  }
}

/**
 * Converts a local root `folder-scan` ProjectGroup into a plain-folder-rooted Multi-Repo Project:
 * - Creates or reuses a `kind: 'folder'` Repo at `group.parentPath` (preserving custom hooks if any)
 * - Creates or reuses the owning `Project` + `ProjectHostSetup` and attaches all member Git repos
 * - Re-parents any `FolderWorkspace` rows from the group subtree to `projectId`
 * - Removes the redundant `folder-scan` group subtree and ungroups its repos without deleting them
 */
export function upgradeFolderScanGroupToMultiRepoProject(
  state: FolderScanGroupMigrationState,
  groupId: string,
  options: { allowCustomHooks?: boolean } = {}
): FolderScanGroupUpgradeResult {
  const groups = state.projectGroups ?? []
  const group = groups.find((entry) => entry.id === groupId)
  if (
    !group ||
    group.createdFrom !== 'folder-scan' ||
    !group.parentPath ||
    group.parentGroupId ||
    group.connectionId
  ) {
    return { upgraded: false }
  }
  if (!options.allowCustomHooks && folderScanGroupHasCustomHooks(group)) {
    return { upgraded: false }
  }

  const subtreeIds = getProjectGroupSubtreeIds(groups, group.id)
  const memberRepos = state.repos.filter(
    (repo) =>
      !isFolderRepo(repo) &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      Boolean(repo.projectGroupId) &&
      subtreeIds.has(repo.projectGroupId!)
  )
  if (memberRepos.length === 0) {
    return { upgraded: false }
  }

  const normalizedParent = normalizeRuntimePathForComparison(group.parentPath)
  let anchorRepo = state.repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      normalizeRuntimePathForComparison(repo.path) === normalizedParent
  )
  const now = Date.now()
  if (!anchorRepo) {
    anchorRepo = {
      id: randomUUID(),
      path: group.parentPath,
      displayName: group.name,
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      addedAt: now,
      kind: 'folder',
      externalWorktreeVisibilityLegacy: false,
      projectHostSetupMethod: 'imported-existing-folder',
      ...(group.hookSettings ? { hookSettings: group.hookSettings } : {})
    }
    state.repos = [...state.repos, anchorRepo]
  } else if (group.hookSettings && !anchorRepo.hookSettings) {
    anchorRepo.hookSettings = group.hookSettings
  }

  const projects = state.projects ?? []
  const setups = state.projectHostSetups ?? []
  let setup: ProjectHostSetup | undefined = setups.find((entry) => entry.repoId === anchorRepo.id)
  let project: Project | undefined = setup
    ? projects.find((entry) => entry.id === setup!.projectId)
    : undefined

  if (!project) {
    const createdProject: Project = {
      id: randomUUID(),
      displayName: group.name,
      kind: 'folder',
      badgeColor: anchorRepo.badgeColor,
      sourceRepoIds: [anchorRepo.id],
      createdAt: now,
      updatedAt: now
    }
    project = createdProject
    state.projects = [...projects, createdProject]
  }
  const resolvedProject = project
  if (!setup) {
    const createdSetup: ProjectHostSetup = {
      id: randomUUID(),
      projectId: resolvedProject.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      repoId: anchorRepo.id,
      path: anchorRepo.path,
      displayName: anchorRepo.displayName,
      kind: 'folder',
      setupState: 'ready',
      setupMethod: 'imported-existing-folder',
      createdAt: now,
      updatedAt: now
    }
    setup = createdSetup
    state.projectHostSetups = [...setups, createdSetup]
  }

  const existingMembers = resolvedProject.members ?? []
  const seenPaths = new Set(
    existingMembers
      .map((member) => member.sourcePath)
      .filter((value): value is string => Boolean(value))
      .map(normalizeRuntimePathForComparison)
  )
  const nextMembers: ProjectMember[] = [...existingMembers]
  if (!nextMembers.some((member) => member.repoId === anchorRepo.id)) {
    nextMembers.unshift({
      id: `member_${anchorRepo.id}`,
      displayName: anchorRepo.displayName,
      kind: 'folder',
      repoId: anchorRepo.id,
      sourcePath: anchorRepo.path
    })
    seenPaths.add(normalizedParent)
  }
  for (const repo of memberRepos) {
    const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
    if (seenPaths.has(normalizedRepoPath)) {
      continue
    }
    seenPaths.add(normalizedRepoPath)
    nextMembers.push({
      id: `member_${repo.id}`,
      displayName: repo.displayName,
      kind: 'git',
      repoId: repo.id,
      sourcePath: repo.path,
      ...(repo.gitRemoteIdentity ? { gitRemoteIdentity: repo.gitRemoteIdentity } : {})
    })
  }
  resolvedProject.members = nextMembers
  resolvedProject.updatedAt = now

  // Re-parent any existing FolderWorkspaces from the group subtree onto the Project.
  if (state.folderWorkspaces && state.folderWorkspaces.length > 0) {
    state.folderWorkspaces = state.folderWorkspaces.map((workspace) =>
      subtreeIds.has(workspace.projectGroupId)
        ? { ...workspace, projectId: resolvedProject.id, projectGroupId: '' }
        : workspace
    )
  }

  // Ungroup repos (never delete them) and drop the redundant folder-scan group subtree.
  state.repos = state.repos.map((repo) =>
    repo.projectGroupId && subtreeIds.has(repo.projectGroupId)
      ? { ...repo, projectGroupId: null }
      : repo
  )
  state.projectGroups = groups.filter((entry) => !subtreeIds.has(entry.id))

  return { upgraded: true, projectId: resolvedProject.id, repoId: anchorRepo.id }
}

/**
 * Automatically migrates all local hook-free `folder-scan` ProjectGroups into
 * plain-folder-rooted Multi-Repo Projects. Groups with custom hooks are preserved
 * for explicit 1-click user upgrade.
 */
export function autoMigrateHookFreeFolderScanGroups(state: FolderScanGroupMigrationState): boolean {
  const candidateGroupIds = (state.projectGroups ?? [])
    .filter(
      (group) =>
        group.createdFrom === 'folder-scan' &&
        Boolean(group.parentPath) &&
        !group.parentGroupId &&
        !group.connectionId
    )
    .map((group) => group.id)

  let changed = false
  for (const groupId of candidateGroupIds) {
    const res = upgradeFolderScanGroupToMultiRepoProject(state, groupId, {
      allowCustomHooks: false
    })
    if (res.upgraded) {
      changed = true
    }
  }
  return changed
}
