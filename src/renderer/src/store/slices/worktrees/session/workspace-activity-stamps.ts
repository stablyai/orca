import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import type { AppState } from '../../../types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

/** Live activity stamps by host identity, kept out of worktree and folder records so a stamp replaces no bucket or folder list. */
export type WorkspaceActivityStamps = Readonly<Record<string, number>>

type ActivityRow = { id: string; hostId?: ExecutionHostId; lastActivityAt: number }

type StampState = Pick<
  AppState,
  'worktreesByRepo' | 'folderWorkspaces' | 'workspaceActivityAtByKey'
>

const folderIndexes = new WeakMap<
  readonly FolderWorkspace[],
  ReadonlyMap<string, FolderWorkspace[]>
>()

/** Folder copies by id, built once per catalog array so a stamp looks up its copies without a scan. */
function folderCopiesById(
  folders: readonly FolderWorkspace[]
): ReadonlyMap<string, FolderWorkspace[]> {
  let index = folderIndexes.get(folders)
  if (!index) {
    const built = new Map<string, FolderWorkspace[]>()
    for (const folder of folders) {
      const copies = built.get(folder.id)
      if (copies) {
        copies.push(folder)
      } else {
        built.set(folder.id, [folder])
      }
    }
    folderIndexes.set(folders, built)
    index = built
  }
  return index
}

/** Each loaded copy of a workspace id as [host identity, persisted activity], from the catalog's id indexes. */
function workspaceCopies(state: StampState, workspaceId: string): [string, number][] {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return (folderCopiesById(selectFolderWorkspaces(state)).get(scope.folderWorkspaceId) ?? []).map(
      (copy) => [getFolderWorkspaceHostIdentity(copy), copy.lastActivityAt]
    )
  }
  return getIndexedWorktreesById(selectWorktreesByRepo(state), workspaceId).map((row) => [
    composeWorktreeHostIdentity(row.hostId, row.id),
    row.lastActivityAt
  ])
}

/** Map size right after its last prune; a copy inherits it, so pruning runs only once the map doubles. */
const sizeAfterPrune = new WeakMap<WorkspaceActivityStamps, number>()
const PRUNE_FLOOR = 64

function prunedStamps(state: StampState): Record<string, number> {
  const next: Record<string, number> = {}
  const checked = new Map<string, [string, number][]>()
  for (const key in state.workspaceActivityAtByKey) {
    const stamp = state.workspaceActivityAtByKey[key]!
    const id = getWorktreeIdFromHostIdentity(key)
    let copies = checked.get(id)
    if (!copies) {
      copies = workspaceCopies(state, id)
      checked.set(id, copies)
    }
    if (copies.some(([identity, recorded]) => identity === key && recorded < stamp)) {
      next[key] = stamp
    }
  }
  return next
}

/**
 * Stamps every copy loaded now (a copy that loads later keeps its own record). Stamps whose copy is gone or
 * whose record caught up are dropped once the map doubles, so it stays bounded by live workspaces at
 * amortized constant lookups per stamp. Null when nothing is loaded.
 */
export function stampWorkspaceActivity(
  state: StampState,
  workspaceId: string,
  at: number
): WorkspaceActivityStamps | null {
  const stamped = workspaceCopies(state, workspaceId)
  if (stamped.length === 0) {
    return null
  }
  const current = state.workspaceActivityAtByKey
  const baseline = sizeAfterPrune.get(current) ?? 0
  const prune = Object.keys(current).length >= Math.max(PRUNE_FLOOR, baseline * 2)
  const next = prune ? prunedStamps(state) : { ...current }
  for (const [identity] of stamped) {
    next[identity] = at
  }
  sizeAfterPrune.set(next, prune ? Object.keys(next).length : baseline)
  return next
}

/** A row's activity: its live stamp when newer than the persisted record, else the record. */
export function selectWorkspaceLastActivityAt(
  stamps: WorkspaceActivityStamps,
  row: ActivityRow,
  key: string = composeWorktreeHostIdentity(row.hostId, row.id)
): number {
  const stamp = stamps[key]
  return stamp !== undefined && stamp > row.lastActivityAt ? stamp : row.lastActivityAt
}

/** Rows with live stamps applied; only stamped rows reallocate, and an unstamped list keeps its identity. */
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: T[],
  stamps: WorkspaceActivityStamps
): T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  stamps: WorkspaceActivityStamps
): readonly T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  stamps: WorkspaceActivityStamps
): readonly T[] {
  let result: T[] | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const lastActivityAt = selectWorkspaceLastActivityAt(stamps, row)
    if (lastActivityAt !== row.lastActivityAt) {
      result ??= rows.slice()
      result[index] = { ...row, lastActivityAt }
    }
  }
  return result ?? rows
}
