import { toAiVaultProjectKey } from '../../../shared/ai-vault/scanning/ai-vault-project-key'
import { aiVaultWorkspaceScopeRoot } from '../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import type { AiVaultSearchScopeIdentity } from '../../../shared/ai-vault/search/ai-vault-search-scope'
import { buildFolderHostGroupIndex } from '../../../shared/folder-workspaces/folder-host-group-index'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  splitWorktreeIdForFilesystem,
  worktreeIdsEqual
} from '../../../shared/worktree/id'
import { areRuntimePathsEqual } from '../../../shared/worktree/visibility/ownership'
import type { SessionSearchScopeCatalog } from './session-search-scope-catalog'
import type { SessionSearchHostScope } from '../session-search-service'
import { managedWorktreeDirectories, ScopePathSet } from './session-search-scope-paths'

type ScopeRepo = SessionSearchScopeCatalog['repos'][number]

/** Unknown scope must never widen to an unrestricted search. */
export function resolveSessionSearchScope(
  within: AiVaultSearchScopeIdentity,
  catalog: SessionSearchScopeCatalog | null
): SessionSearchHostScope {
  if (!catalog) {
    return { kind: 'unknown' }
  }
  const paths =
    within.kind === 'workspace'
      ? resolveWorkspaceScope(within.worktreeId, catalog)
      : resolveProjectScope(within.projectKey, catalog)
  return paths.length > 0 ? { kind: 'resolved', paths } : { kind: 'unknown' }
}

// Transcripts retain the working directory used before a workspace rename.
function resolveWorkspaceScope(worktreeId: string, catalog: SessionSearchScopeCatalog): string[] {
  const workspaceKey = parseWorkspaceKey(worktreeId)
  if (workspaceKey?.type === 'folder') {
    const paths = new ScopePathSet()
    const result = resolveQualifiedFolderWorkspaceResult(
      catalog.readFolderHostState(),
      workspaceKey.folderWorkspaceId,
      catalog.executionHostId
    )
    if (result.kind === 'selected') {
      paths.add(result.value.workspace.folderPath)
    }
    return paths.folded()
  }
  const repo = repoById(catalog, getRepoIdFromWorktreeId(worktreeId))
  if (!repo) {
    return []
  }
  const registeredId = registeredWorktreeId(worktreeId, repo, catalog)
  if (registeredId === null) {
    return []
  }
  const paths = new ScopePathSet()
  addWorkspacePaths(paths, registeredId, catalog)
  return paths.folded()
}

// Resolve client-supplied IDs through registration to reject arbitrary search paths.
export function registeredWorktreeId(
  worktreeId: string,
  repo: ScopeRepo,
  catalog: SessionSearchScopeCatalog
): string | null {
  if (catalog.worktreeMeta[worktreeId]) {
    return worktreeId
  }
  for (const key in catalog.worktreeMeta) {
    if (Object.hasOwn(catalog.worktreeMeta, key) && worktreeIdsEqual(key, worktreeId)) {
      return key
    }
  }
  // Checkouts and folder workspaces can use the registered repo path without a workspace row.
  const named = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return named && areRuntimePathsEqual(named, repo.path) ? getRepoMainWorktreeId(repo) : null
}

function resolveProjectScope(projectKey: string, catalog: SessionSearchScopeCatalog): string[] {
  const paths = new ScopePathSet()
  const repoIds = new Set<string>()
  for (const setup of catalog.projectHostSetups) {
    if (toAiVaultProjectKey(setup.projectId, setup.repoId) === projectKey) {
      repoIds.add(setup.repoId)
      paths.add(setup.path)
      paths.add(setup.worktreeBasePath)
    }
  }
  const projectId = projectKey.startsWith('project:') ? projectKey.slice('project:'.length) : null
  for (const project of catalog.projects) {
    if (project.id === projectId) {
      for (const repoId of project.sourceRepoIds) {
        repoIds.add(repoId)
      }
    }
  }
  if (projectKey.startsWith('repo:')) {
    const repoId = projectKey.slice('repo:'.length)
    repoIds.add(repoId)
    // A folder workspace's project is its group, sent as a synthetic repo id.
    const projectGroupId = projectGroupIdFromRepoId(repoId)
    if (projectGroupId) {
      addGroupFolderPaths(paths, projectGroupId, catalog)
    }
  }
  for (const worktreeId in catalog.worktreeMeta) {
    if (!Object.hasOwn(catalog.worktreeMeta, worktreeId)) {
      continue
    }
    const meta = catalog.worktreeMeta[worktreeId]
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if (toAiVaultProjectKey(meta.projectId ?? null, repoId) === projectKey) {
      repoIds.add(repoId)
    }
  }
  for (const repoId of repoIds) {
    const repo = repoById(catalog, repoId)
    if (repo) {
      addRepoScopePaths(paths, repo, catalog)
    }
  }
  return paths.folded()
}

// Resolve hosts only for the group's rows; a row with a duplicated id must be the selected one.
function addGroupFolderPaths(
  paths: ScopePathSet,
  projectGroupId: string,
  catalog: SessionSearchScopeCatalog
): void {
  const state = catalog.readFolderHostState()
  const folders = state.folderWorkspaces.filter((row) => row.projectGroupId === projectGroupId)
  if (folders.length === 0) {
    return
  }
  // Collect each member's id copies once; resolving against the whole catalog rescans it per member.
  const copiesById = new Map<string, typeof folders>(folders.map((folder) => [folder.id, []]))
  for (const row of state.folderWorkspaces) {
    copiesById.get(row.id)?.push(row)
  }
  const index = buildFolderHostGroupIndex(state.projectGroups)
  for (const folder of folders) {
    const result = resolveQualifiedFolderWorkspaceResult(
      { ...state, folderWorkspaces: copiesById.get(folder.id) },
      folder.id,
      catalog.executionHostId,
      index
    )
    if (result.kind === 'selected' && result.value.workspace === folder) {
      paths.add(folder.folderPath)
    }
  }
}

function addRepoScopePaths(
  paths: ScopePathSet,
  repo: ScopeRepo,
  catalog: SessionSearchScopeCatalog
): void {
  paths.add(repo.path)
  for (const directory of managedWorktreeDirectories(repo, catalog.settings)) {
    paths.add(directory)
  }
  for (const worktreeId in catalog.worktreeMeta) {
    if (
      !Object.hasOwn(catalog.worktreeMeta, worktreeId) ||
      getRepoIdFromWorktreeId(worktreeId) !== repo.id
    ) {
      continue
    }
    addWorkspacePaths(paths, worktreeId, catalog)
  }
}

function addWorkspacePaths(
  paths: ScopePathSet,
  worktreeId: string,
  catalog: SessionSearchScopeCatalog
): void {
  const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  if (worktreePath) {
    const taskFolderRoot = catalog.worktreeMeta[worktreeId]?.taskFolderRoot
    paths.add(aiVaultWorkspaceScopeRoot({ path: worktreePath, taskFolderRoot }))
  }
  addPriorWorktreePaths(paths, worktreeId, catalog)
}

export function unclaimedPriorWorktreeIds(
  worktreeId: string,
  catalog: SessionSearchScopeCatalog
): string[] {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const priors: string[] = []
  for (const priorWorktreeId of catalog.worktreeMeta[worktreeId]?.priorWorktreeIds ?? []) {
    if (worktreeIdsEqual(priorWorktreeId, worktreeId) || catalog.worktreeMeta[priorWorktreeId]) {
      continue
    }
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    if (parsed?.repoId === repoId) {
      priors.push(priorWorktreeId)
    }
  }
  return priors
}

// A prior ID registered again belongs to its current workspace, not its former owner.
function addPriorWorktreePaths(
  paths: ScopePathSet,
  worktreeId: string,
  catalog: SessionSearchScopeCatalog
): void {
  for (const priorWorktreeId of unclaimedPriorWorktreeIds(worktreeId, catalog)) {
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    if (parsed) {
      paths.add(parsed.worktreePath)
    }
  }
}

function repoById(catalog: SessionSearchScopeCatalog, repoId: string): ScopeRepo | undefined {
  return catalog.repos.find((repo) => repo.id === repoId)
}
