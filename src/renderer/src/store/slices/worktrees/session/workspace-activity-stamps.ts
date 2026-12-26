import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import { findIndexedDetectedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { AppState } from '../../../types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

type StampTable = {
  /** Insertion order is check order: a checked stamp that is still live moves to the back. */
  byKey: Map<string, number>
  keysById: Map<string, Set<string>>
  changes?: { version: number; keys: string[] }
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
  Partial<Pick<AppState, 'detectedWorktreesByRepo'>> &
  WorkspaceActivityStampSlots

type StampTarget = { id: string; hostId?: ExecutionHostId } | { identity: string }

/** Shared by every store's initial state; the first write gives a store its own table. */
export const NO_ACTIVITY_STAMPS: ActivityStamps = {
  table: { byKey: new Map(), keysById: new Map() }
}

function ownTable(stamps: ActivityStamps): StampTable {
  return stamps === NO_ACTIVITY_STAMPS ? { byKey: new Map(), keysById: new Map() } : stamps.table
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
  const copies: [string, number][] = []
  const seen = new Set<string>()
  for (const row of getIndexedWorktreesById(selectWorktreesByRepo(state), workspaceId)) {
    const identity = composeWorktreeHostIdentity(row.hostId, row.id)
    if (!seen.has(identity)) {
      seen.add(identity)
      copies.push([identity, row.lastActivityAt])
    }
  }
  for (const row of findIndexedDetectedWorktrees(
    selectDetectedWorktreesByRepo(state),
    workspaceId
  )) {
    const identity = composeWorktreeHostIdentity(row.hostId, row.id)
    if (!seen.has(identity)) {
      seen.add(identity)
      copies.push([identity, row.lastActivityAt])
    }
  }
  return copies
}

// Keep skipped publications bounded even when a lineage tree stays dormant.
const CHANGE_LIMIT = 1024

function recordChange(table: StampTable, key: string): void {
  const changes = (table.changes ??= { version: 0, keys: new Array<string>() })
  changes.keys[changes.version % CHANGE_LIMIT] = key
  changes.version++
}

export function createActivityStampCursor(initial: ActivityStamps) {
  let table = initial.table
  let version = table.changes?.version ?? 0
  return (next: ActivityStamps, visit: (key: string) => void): boolean => {
    const previous = table
    const start = version
    table = next.table
    const changes = table.changes
    version = changes?.version ?? 0
    if (previous !== table && previous !== NO_ACTIVITY_STAMPS.table) {
      return false
    }
    if (!changes) {
      return previous === table
    }
    if (version - start > CHANGE_LIMIT) {
      return false
    }
    for (let i = start; i < version; i++) {
      visit(changes.keys[i % CHANGE_LIMIT]!)
    }
    return true
  }
}

function deleteKey(table: StampTable, key: string): void {
  table.byKey.delete(key)
  recordChange(table, key)
  const id = getWorktreeIdFromHostIdentity(key)
  const keys = table.keysById.get(id)
  keys?.delete(key)
  if (keys?.size === 0) {
    table.keysById.delete(id)
  }
}

// Why two: each write retires more stale stamps than it adds, so the table tracks live workspaces.
const STAMPS_CHECKED_PER_WRITE = 2

/** Checks the oldest stamps: drops one whose copy is gone or whose record caught up, else moves it to the back. */
function retireStaleStamps(state: StampState, table: StampTable): void {
  const checks = Math.min(STAMPS_CHECKED_PER_WRITE, table.byKey.size)
  for (let check = 0; check < checks; check += 1) {
    const oldest = table.byKey.entries().next()
    if (oldest.done) {
      return
    }
    const [key, stamp] = oldest.value
    const live = workspaceCopies(state, getWorktreeIdFromHostIdentity(key)).some(
      ([identity, recorded]) => identity === key && recorded < stamp
    )
    if (live) {
      table.byKey.delete(key)
      table.byKey.set(key, stamp)
    } else {
      deleteKey(table, key)
    }
  }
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
  retireStaleStamps(state, table)
  for (const [identity] of stamped) {
    // Why delete first: a fresh stamp goes to the back of the check order.
    table.byKey.delete(identity)
    table.byKey.set(identity, at)
    recordChange(table, identity)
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

/** Teardown patch: a target without a host retires every copy of its id, one with a host or identity only that copy. */
export function retireWorkspaceActivityStamps(
  state: WorkspaceActivityStampSlots,
  targets: readonly StampTarget[]
): Partial<WorkspaceActivityStampSlots> {
  const patch: Partial<WorkspaceActivityStampSlots> = {}
  for (const target of targets) {
    const id = 'identity' in target ? getWorktreeIdFromHostIdentity(target.identity) : target.id
    const slot = isFolderKey(id) ? 'folderActivityStamps' : 'worktreeActivityStamps'
    const table = (patch[slot] ?? state[slot]).table
    const keys =
      'identity' in target
        ? table.byKey.has(target.identity)
          ? [target.identity]
          : []
        : target.hostId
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

/** Teardown patch for the folder copies a catalog write dropped; free while no folder is stamped. */
export function retireDroppedFolderStamps(
  state: Pick<WorkspaceActivityStampSlots, 'folderActivityStamps'>,
  previous: readonly FolderWorkspace[],
  next: readonly FolderWorkspace[]
): Partial<WorkspaceActivityStampSlots> {
  const table = state.folderActivityStamps.table
  if (table.byKey.size === 0 || previous === next) {
    return {}
  }
  const kept = new Set(next.map(getFolderWorkspaceHostIdentity))
  let retired = false
  for (const folder of previous) {
    const key = getFolderWorkspaceHostIdentity(folder)
    if (!kept.has(key) && table.byKey.has(key)) {
      deleteKey(table, key)
      retired = true
    }
  }
  return retired ? { folderActivityStamps: { table } } : {}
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

const stampedRows = new WeakMap<ActivityRow, { lastActivityAt: number; stamped: ActivityRow }>()

/** Memoized per (row, stamp) so unaffected rows keep their identity. */
function stampRow<T extends ActivityRow>(row: T, lastActivityAt: number): T {
  const cached = stampedRows.get(row)
  if (cached && cached.lastActivityAt === lastActivityAt) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cached.stamped was constructed as `{ ...row, lastActivityAt }` for this exact `row: T`.
    return cached.stamped as T
  }
  const stamped = { ...row, lastActivityAt }
  stampedRows.set(row, { lastActivityAt, stamped })
  return stamped
}

/** Rows with live stamps applied. */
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
      result[index] = stampRow(row, lastActivityAt)
    }
  }
  return result ?? rows
}

/** Folder records with live stamps applied; their ids are unscoped, so each is looked up by host identity. */
export function withFolderActivityStamps(
  folders: readonly FolderWorkspace[],
  { folderActivityStamps }: Pick<WorkspaceActivityStampSlots, 'folderActivityStamps'>
): readonly FolderWorkspace[] {
  if (folderActivityStamps.table.byKey.size === 0) {
    return folders
  }
  let changed = false
  const stamped = folders.map((folder) => {
    const lastActivityAt = selectWorkspaceLastActivityAt(
      folderActivityStamps,
      folder,
      getFolderWorkspaceHostIdentity(folder)
    )
    if (lastActivityAt === folder.lastActivityAt) {
      return folder
    }
    changed = true
    return stampRow(folder, lastActivityAt)
  })
  return changed ? stamped : folders
}
