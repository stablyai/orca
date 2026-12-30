import type { AiVaultSearchScopeIdentity } from '../../../shared/ai-vault/search/ai-vault-search-scope'
import { aiVaultWorkspaceScopeRoot } from '../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import {
  aiVaultWorkspaceSharesScopePath,
  type AiVaultWorkspaceScopeOwner,
  type AiVaultWorkspaceScopeParticipant
} from '../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { buildFolderHostGroupIndex } from '../../../shared/folder-workspaces/folder-host-group-index'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import type {
  SessionSearchFolderHostState,
  SessionSearchScopeCatalog
} from './session-search-scope-catalog'
import { registeredWorktreeId, unclaimedPriorWorktreeIds } from './session-search-scope-resolution'

/** Collect all live repo-backed and folder-workspace participants on the answering execution host. */
function collectHostWorkspaceParticipants(
  catalog: SessionSearchScopeCatalog,
  folderState: SessionSearchFolderHostState
): AiVaultWorkspaceScopeParticipant[] {
  const hostId = catalog.executionHostId
  const participants = new Map<string, AiVaultWorkspaceScopeParticipant>()
  for (const repo of catalog.repos) {
    const mainId = getRepoMainWorktreeId(repo)
    participants.set(mainId, { id: mainId, path: repo.path, hostId })
  }
  for (const metaId of Object.keys(catalog.worktreeMeta)) {
    const worktreePath = splitWorktreeIdForFilesystem(metaId)?.worktreePath
    if (worktreePath) {
      const meta = catalog.worktreeMeta[metaId]
      participants.set(metaId, {
        id: metaId,
        path: worktreePath,
        taskFolderRoot: meta?.taskFolderRoot,
        isArchived: meta?.isArchived,
        hostId
      })
    }
  }
  if (folderState.folderWorkspaces.length > 0) {
    const index = buildFolderHostGroupIndex(folderState.projectGroups)
    const copiesById = new Map<string, SessionSearchFolderHostState['folderWorkspaces'][number][]>()
    for (const row of folderState.folderWorkspaces) {
      if ('isArchived' in row && row.isArchived === true) {
        continue
      }
      const list = copiesById.get(row.id) ?? []
      list.push(row)
      copiesById.set(row.id, list)
    }
    for (const [id, copies] of copiesById) {
      const resolved = resolveQualifiedFolderWorkspaceResult(
        { ...folderState, folderWorkspaces: copies },
        id,
        hostId,
        index
      )
      if (resolved.kind === 'selected') {
        const key = folderWorkspaceKey(id)
        participants.set(key, {
          id: key,
          path: resolved.value.workspace.folderPath,
          hostId
        })
      }
    }
  }
  return [...participants.values()]
}

/** Resolve the selected Workspace's owner descriptor so search filters shared-directory results accurately. */
export function resolveWorkspaceSearchOwner(
  within: AiVaultSearchScopeIdentity | undefined,
  catalog: SessionSearchScopeCatalog | null
): AiVaultWorkspaceScopeOwner | null {
  if (!catalog || within?.kind !== 'workspace') {
    return null
  }
  const folderState = catalog.readFolderHostState()
  const workspaceKey = parseWorkspaceKey(within.worktreeId)
  if (workspaceKey?.type === 'folder') {
    const index = buildFolderHostGroupIndex(folderState.projectGroups)
    const selected = resolveQualifiedFolderWorkspaceResult(
      folderState,
      workspaceKey.folderWorkspaceId,
      catalog.executionHostId,
      index
    )
    if (selected.kind !== 'selected') {
      return { worktreeId: within.worktreeId }
    }
    const activeParticipant: AiVaultWorkspaceScopeParticipant = {
      id: within.worktreeId,
      path: selected.value.workspace.folderPath,
      hostId: catalog.executionHostId
    }
    const sharesPath = aiVaultWorkspaceSharesScopePath(
      activeParticipant,
      collectHostWorkspaceParticipants(catalog, folderState)
    )
    return { worktreeId: within.worktreeId, ...(sharesPath ? { sharesPath: true } : {}) }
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
  const activeParticipant: AiVaultWorkspaceScopeParticipant | null =
    activeRoot && activePath
      ? {
          id: worktreeId,
          path: activePath,
          taskFolderRoot: catalog.worktreeMeta[worktreeId]?.taskFolderRoot,
          hostId: catalog.executionHostId
        }
      : null
  const sharesPath = aiVaultWorkspaceSharesScopePath(
    activeParticipant,
    collectHostWorkspaceParticipants(catalog, folderState)
  )
  const priorWorktreeIds = unclaimedPriorWorktreeIds(worktreeId, catalog)
  return {
    worktreeId,
    ...(priorWorktreeIds.length > 0 ? { priorWorktreeIds } : {}),
    ...(sharesPath ? { sharesPath: true } : {})
  }
}
