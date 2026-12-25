import type { AiVaultSearchScopeIdentity } from '../../../shared/ai-vault/search/ai-vault-search-scope'
import { aiVaultWorkspaceScopeRoot } from '../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import {
  aiVaultWorkspaceSharesScopePath,
  type AiVaultWorkspaceScopeOwner
} from '../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { buildFolderHostGroupIndex } from '../../../shared/folder-workspaces/folder-host-group-index'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  splitWorktreeIdForFilesystem,
  worktreeIdsEqual
} from '../../../shared/worktree/id'
import type {
  SessionSearchFolderHostState,
  SessionSearchScopeCatalog
} from './session-search-scope-catalog'
import { registeredWorktreeId, unclaimedPriorWorktreeIds } from './session-search-scope-resolution'

/** Resolve the selected Workspace's owner descriptor so search filters shared-directory results accurately. */
export function resolveWorkspaceSearchOwner(
  within: AiVaultSearchScopeIdentity | undefined,
  catalog: SessionSearchScopeCatalog | null
): AiVaultWorkspaceScopeOwner | null {
  if (!catalog || within?.kind !== 'workspace') {
    return null
  }
  const workspaceKey = parseWorkspaceKey(within.worktreeId)
  if (workspaceKey?.type === 'folder') {
    return resolveFolderWorkspaceSearchOwner(
      within.worktreeId,
      workspaceKey.folderWorkspaceId,
      catalog
    )
  }
  const repo = catalog.repos.find(
    (candidate) => candidate.id === getRepoIdFromWorktreeId(within.worktreeId)
  )
  const worktreeId =
    (repo ? registeredWorktreeId(within.worktreeId, repo, catalog) : null) ?? within.worktreeId
  const activePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  const activeRoot = activePath
    ? aiVaultWorkspaceScopeRoot({
        path: activePath,
        taskFolderRoot: catalog.worktreeMeta[worktreeId]?.taskFolderRoot
      })
    : null
  const participants = new Map<
    string,
    { id: string; path: string; taskFolderRoot?: string; isArchived?: boolean }
  >()
  if (repo) {
    const mainId = getRepoMainWorktreeId(repo)
    participants.set(mainId, { id: mainId, path: repo.path })
  }
  for (const metaId of Object.keys(catalog.worktreeMeta)) {
    const worktreePath = splitWorktreeIdForFilesystem(metaId)?.worktreePath
    if (worktreePath) {
      const meta = catalog.worktreeMeta[metaId]
      participants.set(metaId, {
        id: metaId,
        path: worktreePath,
        taskFolderRoot: meta?.taskFolderRoot,
        isArchived: meta?.isArchived
      })
    }
  }
  const activeParticipant =
    activeRoot && activePath
      ? {
          id: worktreeId,
          path: activePath,
          taskFolderRoot: catalog.worktreeMeta[worktreeId]?.taskFolderRoot
        }
      : null
  const sharesPath = aiVaultWorkspaceSharesScopePath(activeParticipant, [...participants.values()])
  const priorWorktreeIds = unclaimedPriorWorktreeIds(worktreeId, catalog)
  return {
    worktreeId,
    ...(priorWorktreeIds.length > 0 ? { priorWorktreeIds } : {}),
    ...(sharesPath ? { sharesPath: true } : {})
  }
}

function resolveFolderWorkspaceSearchOwner(
  worktreeId: string,
  folderWorkspaceId: string,
  catalog: SessionSearchScopeCatalog
): AiVaultWorkspaceScopeOwner {
  const state = catalog.readFolderHostState()
  const index = buildFolderHostGroupIndex(state.projectGroups)
  const selected = resolveQualifiedFolderWorkspaceResult(
    state,
    folderWorkspaceId,
    catalog.executionHostId,
    index
  )
  if (selected.kind !== 'selected') {
    return { worktreeId }
  }
  const targetPath = normalizeRuntimePathForComparison(selected.value.workspace.folderPath)
  const copiesById = new Map<string, SessionSearchFolderHostState['folderWorkspaces'][number][]>()
  for (const row of state.folderWorkspaces) {
    if ('isArchived' in row && row.isArchived === true) {
      continue
    }
    const list = copiesById.get(row.id) ?? []
    list.push(row)
    copiesById.set(row.id, list)
  }
  let sharesPath = false
  for (const [id, copies] of copiesById) {
    if (worktreeIdsEqual(folderWorkspaceKey(id), worktreeId)) {
      continue
    }
    const resolved = resolveQualifiedFolderWorkspaceResult(
      { ...state, folderWorkspaces: copies },
      id,
      catalog.executionHostId,
      index
    )
    if (
      resolved.kind === 'selected' &&
      normalizeRuntimePathForComparison(resolved.value.workspace.folderPath) === targetPath
    ) {
      sharesPath = true
      break
    }
  }
  return { worktreeId, ...(sharesPath ? { sharesPath: true } : {}) }
}
