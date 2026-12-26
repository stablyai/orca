import { resolveQualifiedFolderWorkspaceResult } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type {
  QualifiedFolderHostState,
  FolderHostWorkspace
} from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import {
  buildFolderHostGroupIndex,
  type CatalogGroups,
  type FolderHostGroupIndex
} from '../../../../shared/folder-workspaces/folder-host-group-index'
import type { AppState } from '../types'

// ─── Keyed records ───────────────────────────────────────────────────

/** One folder workspace on the host that owns it; another host's row with the same id never answers. */
export function selectFolderWorkspaceOnHost(
  state: Pick<AppState, 'folderWorkspaces' | 'repos' | 'projectGroups'>,
  folderWorkspaceId: string,
  hostId: ExecutionHostId
): FolderWorkspace | undefined {
  const result = resolveQualifiedIndexedFolderWorkspace<FolderWorkspace>(
    state,
    folderWorkspaceId,
    hostId
  )
  return result.kind === 'selected' ? result.value.workspace : undefined
}

const folderRecordsById = new WeakMap<
  readonly FolderWorkspace[],
  ReadonlyMap<string, FolderWorkspace>
>()

/** Directory readers preserve catalog order, including unqualified twin rows. */
export function findFolderWorkspaceRecord(
  folderWorkspaces: readonly FolderWorkspace[],
  folderWorkspaceId: string,
  hostId?: ExecutionHostId
): FolderWorkspace | undefined {
  let index = folderRecordsById.get(folderWorkspaces)
  if (!index) {
    const rows = new Map<string, FolderWorkspace>()
    for (const folder of folderWorkspaces) {
      const id = folder.id
      for (const key of [id, `${id}\0${getRepoExecutionHostId(folder)}`]) {
        if (!rows.has(key)) {
          rows.set(key, folder)
        }
      }
    }
    index = rows
    folderRecordsById.set(folderWorkspaces, index)
  }
  return index.get(hostId ? `${folderWorkspaceId}\0${hostId}` : folderWorkspaceId)
}

const groupIndexes = new WeakMap<CatalogGroups, FolderHostGroupIndex>()

export function folderGroupIndex(catalog: CatalogGroups): FolderHostGroupIndex {
  let index = groupIndexes.get(catalog)
  if (!index) {
    index = buildFolderHostGroupIndex(catalog)
    groupIndexes.set(catalog, index)
  }
  return index
}

const qualifiedFolderOwnerCache = new WeakMap<
  readonly FolderHostWorkspace[],
  {
    groups: QualifiedFolderHostState['projectGroups']
    repos: QualifiedFolderHostState['repos']
    rows: ReadonlyMap<string, readonly FolderHostWorkspace[]>
    positions: ReadonlyMap<FolderHostWorkspace, number>
    results: Map<string, ReturnType<typeof resolveQualifiedFolderWorkspaceResult>>
  }
>()

function qualifiedFolderCacheOf(
  state: QualifiedFolderHostState,
  folders: readonly FolderHostWorkspace[]
) {
  let cache = qualifiedFolderOwnerCache.get(folders)
  if (!cache || cache.groups !== state.projectGroups || cache.repos !== state.repos) {
    const rows = new Map<string, FolderHostWorkspace[]>()
    const positions = new Map<FolderHostWorkspace, number>()
    for (const [index, folder] of folders.entries()) {
      positions.set(folder, index)
      const id = folder.id
      const copies = rows.get(id) ?? []
      copies.push(folder)
      rows.set(id, copies)
    }
    cache = { groups: state.projectGroups, repos: state.repos, rows, positions, results: new Map() }
    qualifiedFolderOwnerCache.set(folders, cache)
  }
  return cache
}

const NO_FOLDER_COPIES: readonly FolderHostWorkspace[] = []

/** The catalog's copies of one folder id from the shared id index (one pass per catalog snapshot); the array is stable until the catalog changes. */
export function selectFolderWorkspaceCopies(
  state: QualifiedFolderHostState,
  folderWorkspaceId: string
): readonly FolderHostWorkspace[] {
  const folders = selectFolderWorkspaces(state)
  return folders
    ? (qualifiedFolderCacheOf(state, folders).rows.get(folderWorkspaceId) ?? NO_FOLDER_COPIES)
    : NO_FOLDER_COPIES
}

export function resolveQualifiedIndexedFolderWorkspace<W extends FolderHostWorkspace>(
  state: QualifiedFolderHostState<W>,
  folderWorkspaceId: string,
  executionHostId?: ExecutionHostId
): ReturnType<typeof resolveQualifiedFolderWorkspaceResult<W>> {
  const folders = selectFolderWorkspaces(state)
  if (!folders) {
    return { kind: 'missing' }
  }
  const cache = qualifiedFolderCacheOf(state, folders)
  const key = executionHostId ? `${folderWorkspaceId}\0${executionHostId}` : folderWorkspaceId
  let result = cache.results.get(key)
  if (!result) {
    const copies = cache.rows.get(folderWorkspaceId)
    result = resolveQualifiedFolderWorkspaceResult(
      { repos: state.repos, projectGroups: state.projectGroups, folderWorkspaces: copies ?? [] },
      folderWorkspaceId,
      executionHostId,
      copies && state.projectGroups ? folderGroupIndex(state.projectGroups) : undefined
    )
    cache.results.set(key, result)
  }
  const positions = cache.positions
  const isCallerResult = (
    value: ReturnType<typeof resolveQualifiedFolderWorkspaceResult>
  ): value is ReturnType<typeof resolveQualifiedFolderWorkspaceResult<W>> =>
    value.kind !== 'selected' ||
    folders[positions.get(value.value.workspace) ?? -1] === value.value.workspace
  return isCallerResult(result)
    ? result
    : resolveQualifiedFolderWorkspaceResult(state, folderWorkspaceId, executionHostId)
}
