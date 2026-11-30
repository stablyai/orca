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

type StampTable = {
  byKey: Map<string, number>
  keysById: Map<string, Set<string>>
  sizeAfterPrune: number
}

/**
 * Live activity stamps by host identity, kept out of worktree and folder records. Successive slot values share
 * one table, so a stamp is a constant-time write; the new slot identity is what tells subscribers to reread.
 */
export type ActivityStamps = { readonly table: StampTable }

export type WorkspaceActivityStampSlots = Pick<
  AppState,
  'worktreeActivityStamps' | 'folderActivityStamps'
>

type ActivityRow = { id: string; hostId?: ExecutionHostId; lastActivityAt: number }

type StampState = Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces'> &
  WorkspaceActivityStampSlots

type StampTarget = { id: string; hostId?: ExecutionHostId }

/** Shared by every store's initial state; the first write gives a store its own table. */
export const NO_ACTIVITY_STAMPS: ActivityStamps = {
  table: { byKey: new Map(), keysById: new Map(), sizeAfterPrune: 0 }
}

function ownTable(stamps: ActivityStamps): StampTable {
  return stamps === NO_ACTIVITY_STAMPS
    ? { byKey: new Map(), keysById: new Map(), sizeAfterPrune: 0 }
    : stamps.table
}

function isFolderKey(workspaceId: string): boolean {
  return parseWorkspaceKey(workspaceId)?.type === 'folder'
}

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

function deleteKey(table: StampTable, key: string): void {
  table.byKey.delete(key)
  const id = getWorktreeIdFromHostIdentity(key)
  const keys = table.keysById.get(id)
  keys?.delete(key)
  if (keys?.size === 0) {
    table.keysById.delete(id)
  }
}

const PRUNE_FLOOR = 64

/** Drops stamps whose copy is gone or whose record caught up; runs once the table doubles, so it is amortized O(1). */
function pruneIfDoubled(state: StampState, table: StampTable): void {
  if (table.byKey.size < Math.max(PRUNE_FLOOR, table.sizeAfterPrune * 2)) {
    return
  }
  // Deleting the entry being visited is safe in Map and Set iteration.
  for (const [id, keys] of table.keysById) {
    const copies = workspaceCopies(state, id)
    for (const key of keys) {
      const stamp = table.byKey.get(key)!
      if (!copies.some(([identity, recorded]) => identity === key && recorded < stamp)) {
        deleteKey(table, key)
      }
    }
  }
  table.sizeAfterPrune = table.byKey.size
}

/**
 * Stamps every copy loaded now (a copy that loads later keeps its own record) and returns the slot patch to set.
 * Null when nothing is loaded.
 */
export function stampWorkspaceActivity(
  state: StampState,
  workspaceId: string,
  at: number
): Partial<WorkspaceActivityStampSlots> | null {
  const stamped = workspaceCopies(state, workspaceId)
  if (stamped.length === 0) {
    return null
  }
  const slot = isFolderKey(workspaceId) ? 'folderActivityStamps' : 'worktreeActivityStamps'
  const table = ownTable(state[slot])
  pruneIfDoubled(state, table)
  for (const [identity] of stamped) {
    table.byKey.set(identity, at)
    const id = getWorktreeIdFromHostIdentity(identity)
    const keys = table.keysById.get(id)
    if (keys) {
      keys.add(identity)
    } else {
      table.keysById.set(id, new Set([identity]))
    }
  }
  const next: ActivityStamps = { table }
  return slot === 'folderActivityStamps'
    ? { folderActivityStamps: next }
    : { worktreeActivityStamps: next }
}

/** Teardown patch: a target without a host retires every copy of its id, one with a host only that copy. */
export function retireWorkspaceActivityStamps(
  state: WorkspaceActivityStampSlots,
  targets: readonly StampTarget[]
): Partial<WorkspaceActivityStampSlots> {
  const patch: Partial<WorkspaceActivityStampSlots> = {}
  for (const target of targets) {
    const slot = isFolderKey(target.id) ? 'folderActivityStamps' : 'worktreeActivityStamps'
    const table = (patch[slot] ?? state[slot]).table
    const keys = target.hostId
      ? [composeWorktreeHostIdentity(target.hostId, target.id)].filter((key) =>
          table.byKey.has(key)
        )
      : [...(table.keysById.get(target.id) ?? [])]
    if (keys.length === 0) {
      continue
    }
    keys.forEach((key) => deleteKey(table, key))
    patch[slot] = { table }
  }
  return patch
}

/** The slot holding a workspace id's stamps. */
export function selectActivityStampsFor(
  slots: WorkspaceActivityStampSlots,
  workspaceId: string
): ActivityStamps {
  return isFolderKey(workspaceId) ? slots.folderActivityStamps : slots.worktreeActivityStamps
}

/** A row's activity: its live stamp when newer than the persisted record, else the record. */
export function selectWorkspaceLastActivityAt(
  stamps: ActivityStamps,
  row: ActivityRow,
  key: string = composeWorktreeHostIdentity(row.hostId, row.id)
): number {
  const stamp = stamps.table.byKey.get(key)
  return stamp !== undefined && stamp > row.lastActivityAt ? stamp : row.lastActivityAt
}

/** Rows with live stamps applied; only stamped rows reallocate, and an unstamped list keeps its identity. */
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: T[],
  slots: WorkspaceActivityStampSlots
): T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  slots: WorkspaceActivityStampSlots
): readonly T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  slots: WorkspaceActivityStampSlots
): readonly T[] {
  if (
    slots.worktreeActivityStamps.table.byKey.size === 0 &&
    slots.folderActivityStamps.table.byKey.size === 0
  ) {
    return rows
  }
  let result: T[] | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const lastActivityAt = selectWorkspaceLastActivityAt(
      selectActivityStampsFor(slots, row.id),
      row
    )
    if (lastActivityAt !== row.lastActivityAt) {
      result ??= rows.slice()
      result[index] = { ...row, lastActivityAt }
    }
  }
  return result ?? rows
}
