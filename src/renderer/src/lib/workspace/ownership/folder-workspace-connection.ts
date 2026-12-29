import { resolveFolderWorkspaceRowHost } from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type {
  FolderWorkspaceHost,
  FolderWorkspaceHostState,
  FolderWorkspaceHostState as FolderWorkspaceConnectionState
} from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  folderGroupIndex,
  selectFolderWorkspaceCopies
} from '@/store/workspaces/catalog/folder-workspace-record-index'

/** `groupHostId` is the host of the folder's own group row, absent while that row is missing or duplicated. */
type ResolvedFolderWorkspaceHost = FolderWorkspaceHost & { groupHostId?: ExecutionHostId }

type ConnectionsByRepos = WeakMap<
  FolderWorkspaceHostState['repos'],
  Map<string, ResolvedFolderWorkspaceHost>
>
// Retained folder tab strips read on every store write; host inference needs only these catalogs.
const folderConnections = new WeakMap<
  FolderWorkspaceHostState['folderWorkspaces'],
  WeakMap<FolderWorkspaceHostState['projectGroups'], ConnectionsByRepos>
>()

function resolveFolderWorkspaceHostWithGroup(
  state: FolderWorkspaceConnectionState,
  folderWorkspaceId: string
): ResolvedFolderWorkspaceHost {
  // Agent status replay resolves every folder with a status; id indexes keep that one catalog pass.
  const rows = selectFolderWorkspaceCopies(state, folderWorkspaceId)
  if (rows.length !== 1) {
    return { kind: rows.length === 0 ? 'missing' : 'ambiguous' }
  }
  const groupIndex = folderGroupIndex(state.projectGroups)
  const groups = groupIndex.byId.get(rows[0].projectGroupId) ?? []
  const host = resolveFolderWorkspaceRowHost(state, rows[0], groups, groupIndex.children)
  return groups.length === 1 ? { ...host, groupHostId: getRepoExecutionHostId(groups[0]) } : host
}

function readFolderWorkspaceHost(
  state: FolderWorkspaceConnectionState,
  folderWorkspaceId: string
): ResolvedFolderWorkspaceHost {
  const folders = selectFolderWorkspaces(state)
  if (!folders || !state.projectGroups || !state.repos) {
    return resolveFolderWorkspaceHostWithGroup(state, folderWorkspaceId)
  }
  let byGroups = folderConnections.get(folders)
  if (!byGroups) {
    byGroups = new WeakMap()
    folderConnections.set(folders, byGroups)
  }
  let byRepos = byGroups.get(state.projectGroups)
  if (!byRepos) {
    byRepos = new WeakMap()
    byGroups.set(state.projectGroups, byRepos)
  }
  let byFolderId = byRepos.get(state.repos)
  if (!byFolderId) {
    byFolderId = new Map()
    byRepos.set(state.repos, byFolderId)
  }
  const cached = byFolderId.get(folderWorkspaceId)
  if (cached) {
    return cached
  }
  const host = resolveFolderWorkspaceHostWithGroup(state, folderWorkspaceId)
  // Missing IDs are unbounded; keep only answers for this immutable catalog's folders.
  if (host.kind !== 'missing') {
    byFolderId.set(folderWorkspaceId, host)
  }
  return host
}

function getHostConnectionId(host: FolderWorkspaceHost): string | null | undefined {
  switch (host.kind) {
    case 'ssh':
      return host.targetId
    // Use the owning server’s SSH target so its status resolves there rather than reading as local.
    case 'runtime':
      return host.sshTargetId
    case 'local':
      return null
    case 'missing':
    case 'ambiguous':
      return undefined
  }
}

/** Legacy tri-state view of the shared resolution: `undefined` = gone or ambiguous. */
export function getFolderWorkspaceConnectionId(
  state: FolderWorkspaceConnectionState,
  folderWorkspaceId: string
): string | null | undefined {
  return getHostConnectionId(readFolderWorkspaceHost(state, folderWorkspaceId))
}

/** Agent-status ownership: a folder fetch can stamp local before its owning group reaches the renderer, so local needs a known-local group. */
export function getFolderWorkspaceStatusConnectionId(
  state: FolderWorkspaceConnectionState,
  folderWorkspaceId: string
): string | null | undefined {
  const host = readFolderWorkspaceHost(state, folderWorkspaceId)
  if (host.kind === 'local' && host.groupHostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  return getHostConnectionId(host)
}
