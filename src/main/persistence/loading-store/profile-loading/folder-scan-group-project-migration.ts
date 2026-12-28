import { randomUUID } from 'node:crypto'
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
import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { projectGroupHookTrustKey } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProfileSaveDomains } from '../../profile-save-domains'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import {
  migrateFolderWorkspaceToWorktreeMeta,
  type FolderWorkspaceMigrationState
} from './folder-workspace-to-worktree-migration'

export const FOLDER_SCAN_UPGRADE_SAVE_DOMAINS: ProfileSaveDomains = [
  'projects',
  'projectHostSetups',
  'projectGroups',
  'repos',
  'folderWorkspaces',
  'worktreeMeta',
  'worktreeLineageById',
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey',
  'mobileClientTabSelectionsByDeviceId',
  'ui',
  ...WORKSPACE_SESSION_DOMAINS
]

export type FolderScanGroupMigrationState = Pick<
  PersistedState,
  'repos' | 'projects' | 'projectHostSetups' | 'projectGroups' | 'folderWorkspaces' | 'worktreeMeta'
> &
  FolderWorkspaceMigrationState & {
    ui?: Pick<PersistedState['ui'], 'trustedOrcaHooks'>
  }

export type FolderScanGroupUpgradeResult = {
  upgraded: boolean
  projectId?: string
  repoId?: string
  migratedWorktreeIds?: readonly (readonly [string, string])[]
}

/**
 * Returns true if the folder-scan group has user-authored setup/archive hooks
 * in persisted hookSettings or has trusted orca.yaml hooks recorded on this host.
 */
export function folderScanGroupHasCustomHooks(
  group: ProjectGroup,
  trustedOrcaHooks?: PersistedState['ui']['trustedOrcaHooks']
): boolean {
  const inlineSetup = group.hookSettings?.scripts?.setup?.trim()
  const inlineArchive = group.hookSettings?.scripts?.archive?.trim()
  if (inlineSetup || inlineArchive) {
    return true
  }
  const trusted = trustedOrcaHooks?.[projectGroupHookTrustKey(group)]
  return Boolean(trusted?.setup || trusted?.archive || trusted?.all)
}

/**
 * Converts a local root `folder-scan` ProjectGroup into a plain-folder-rooted Multi-Repo Project:
 * - Creates or reuses a `kind: 'folder'` Repo at `group.parentPath` (preserving hooks & hook trust)
 * - Uses canonical `getProjectIdentityKey(anchorRepo)` + `setup.id = anchorRepo.id`
 * - Migrates `FolderWorkspace` rows (plus open tabs, layouts & lineage) into native `worktreeMeta`
 * - Removes the redundant `folder-scan` group subtree and ungroups its repos without deleting them
 */
export function upgradeFolderScanGroupToMultiRepoProject(
  state: FolderScanGroupMigrationState,
  groupId: string,
  options: { allowCustomHooks?: boolean } = {}
): FolderScanGroupUpgradeResult {
  const groups = state.projectGroups ?? []
  const localGroups = groups.filter(
    (entry) => !entry.connectionId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
  )
  const group = localGroups.find((entry) => entry.id === groupId)
  if (!group || group.createdFrom !== 'folder-scan' || !group.parentPath || group.parentGroupId) {
    return { upgraded: false }
  }

  const trustedOrcaHooks = state.ui?.trustedOrcaHooks
  const subtreeIds = getProjectGroupSubtreeIds(localGroups, group.id)
  const hasNonLocalSubtreeRepo = state.repos.some(
    (repo) =>
      Boolean(repo.projectGroupId) &&
      subtreeIds.has(repo.projectGroupId!) &&
      getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID &&
      !groups.some(
        (entry) =>
          entry.id === repo.projectGroupId &&
          getRepoExecutionHostId(entry) === getRepoExecutionHostId(repo)
      )
  )
  if (hasNonLocalSubtreeRepo) {
    return { upgraded: false }
  }
  if (!options.allowCustomHooks) {
    const subtreeGroups = localGroups.filter((entry) => subtreeIds.has(entry.id))
    if (subtreeGroups.some((entry) => folderScanGroupHasCustomHooks(entry, trustedOrcaHooks))) {
      return { upgraded: false }
    }
  }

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
  const existingAtParent = state.repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      normalizeRuntimePathForComparison(repo.path) === normalizedParent
  )
  if (existingAtParent && !isFolderRepo(existingAtParent)) {
    return { upgraded: false }
  }
  let anchorRepo = existingAtParent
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

  const groupTrustKey = projectGroupHookTrustKey(group)
  if (trustedOrcaHooks?.[groupTrustKey]) {
    if (!trustedOrcaHooks[anchorRepo.id]) {
      trustedOrcaHooks[anchorRepo.id] = trustedOrcaHooks[groupTrustKey]
    }
    delete trustedOrcaHooks[groupTrustKey]
  }

  const projects = state.projects ?? []
  const setups = state.projectHostSetups ?? []
  const canonicalProjectId = getProjectIdentityKey(anchorRepo)
  let setup: ProjectHostSetup | undefined = setups.find((entry) => entry.repoId === anchorRepo.id)
  let project: Project | undefined = setup
    ? projects.find((entry) => entry.id === setup!.projectId)
    : projects.find((entry) => entry.id === canonicalProjectId)

  if (!project) {
    const createdProject: Project = {
      id: canonicalProjectId,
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
      id: anchorRepo.id,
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
  if (resolvedProject.tags !== undefined && resolvedProject.tagsUpdatedAt === undefined) {
    resolvedProject.tagsUpdatedAt = resolvedProject.configUpdatedAt ?? 0
  }
  resolvedProject.configUpdatedAt = Math.max(now, (resolvedProject.configUpdatedAt ?? 0) + 1)
  resolvedProject.updatedAt = now

  const migratedWorktreeIds: [string, string][] = []
  if (state.folderWorkspaces && state.folderWorkspaces.length > 0) {
    const remaining: NonNullable<FolderScanGroupMigrationState['folderWorkspaces']> = []
    for (const workspace of state.folderWorkspaces) {
      if (
        !subtreeIds.has(workspace.projectGroupId) ||
        getFolderWorkspaceHostId(workspace, groups) !== LOCAL_EXECUTION_HOST_ID
      ) {
        remaining.push(workspace)
        continue
      }
      const migratedId = migrateFolderWorkspaceToWorktreeMeta({
        state,
        workspace,
        anchorRepo,
        projectId: resolvedProject.id,
        setupId: setup.id
      })
      migratedWorktreeIds.push([folderWorkspaceKey(workspace.id), migratedId])
    }
    state.folderWorkspaces = remaining
  }

  state.repos = state.repos.map((repo) =>
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    repo.projectGroupId &&
    subtreeIds.has(repo.projectGroupId)
      ? { ...repo, projectGroupId: null }
      : repo
  )
  state.projectGroups = groups.filter(
    (entry) =>
      Boolean(entry.connectionId) ||
      getRepoExecutionHostId(entry) !== LOCAL_EXECUTION_HOST_ID ||
      !subtreeIds.has(entry.id)
  )

  return {
    upgraded: true,
    projectId: resolvedProject.id,
    repoId: anchorRepo.id,
    ...(migratedWorktreeIds.length > 0 ? { migratedWorktreeIds } : {})
  }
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
