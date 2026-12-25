import type { AppStateView } from '@/store/retained-views/app-state-view'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderRow } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

/** What the list is filtered to: `global` is G (every folder, working bots), `folders` is F(x)
 *  (those folders only). Both can be on at once; a folder in `folders` follows F before G. */
export type FolderFilterState = {
  readonly global: boolean
  readonly folders: ReadonlySet<string>
  /** S0: every folder's folded state when the filter was entered; null outside a filter. */
  readonly snap: ReadonlyMap<string, boolean> | null
}

export const NO_FILTER: FolderFilterState = {
  global: false,
  folders: new Set<string>(),
  snap: null
}

export function isFiltering(state: FolderFilterState): boolean {
  return state.global || state.folders.size > 0
}

export type FolderListRow = Entry | FolderRow<Entry>
export type NarrowedFolderRow = FolderRow<Entry> & { all: Entry[] }

/** Every member a row stands for, narrowed or not: what size and badge counts read. */
export function rowMembers(row: FolderListRow): readonly Entry[] {
  if (row.kind !== 'folder') {
    return [row]
  }
  return (row as { all?: Entry[] }).all ?? row.members
}

/** Bots whose home has a working status row; paused bots never run. */
export function workingBotIds(view: AppStateView, members: readonly Entry[]): Set<string> {
  const out = new Set<string>()
  const statuses = view.getState().agentStatusByPaneKey
  for (const member of members) {
    if (member.kind !== 'bot' || member.bot.paused) {
      continue
    }
    const rows = statuses.projection.entries(folderWorkspaceKey(member.home.id), statuses)
    if (rows.some((row) => row.state === 'working')) {
      out.add(member.id)
    }
  }
  return out
}

/** Folders with at least one working bot among `rows`: the folders that G unfolds. */
export function hitFolderIds(view: AppStateView, rows: readonly FolderListRow[]): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.kind === 'folder' && workingBotIds(view, rowMembers(row)).size > 0) {
      ids.add(row.folder.id)
    }
  }
  return ids
}

/** Every `lineage:folder:<homeId>` fold key under `rows`: the key a bot row's chats fold on. */
export function sessionFoldKeys(rows: readonly FolderListRow[]): string[] {
  const keys = new Set<string>()
  for (const row of rows) {
    for (const member of rowMembers(row)) {
      if (member.kind === 'bot') {
        keys.add(getLineageGroupKey(folderWorkspaceKey(member.home.id)))
      }
    }
  }
  return [...keys]
}

/** Folded state of every folder among `rows`. */
export function foldSnapshot(rows: readonly FolderListRow[]): Map<string, boolean> {
  const snap = new Map<string, boolean>()
  for (const row of rows) {
    if (row.kind === 'folder') {
      snap.set(row.folder.id, row.folder.folded)
    }
  }
  return snap
}

/** The rows the list draws under `state`. A filtered folder keeps only its working bots (folded
 *  or open, so a folded row with no hit is dropped whole; S-DOT-2 / S-RING-3); a folder without a
 *  hit is dropped whole when it follows G or F. A narrowed row keeps its full members in `all`, so
 *  size and badge counts do not shrink. While nothing is filtered the same `rows` array comes
 *  back, so the store snapshot keeps its identity. */
export type FolderKeyIndex =
  | { readonly byKey: ReadonlyMap<string, { readonly id: string }> }
  | null
  | undefined

/** Two narrowed member lists hold the same entries in the same order. */
function sameMembers(left: readonly Entry[], right: readonly Entry[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index])
}

export function createRowsReader(
  view: AppStateView,
  rows: readonly FolderListRow[],
  state: FolderFilterState,
  grouped?: FolderKeyIndex
): () => readonly FolderListRow[] {
  let last: readonly FolderListRow[] = rows
  const narrowed = new Map<string, { source: FolderRow<Entry>; value: NarrowedFolderRow }>()
  return (): readonly FolderListRow[] => {
    if (!isFiltering(state)) {
      last = rows
      return rows
    }
    const out: FolderListRow[] = []
    for (const row of rows) {
      if (row.kind !== 'folder') {
        const folderId = grouped?.byKey.get(row.id)?.id
        const filtered = state.global || (folderId !== undefined && state.folders.has(folderId))
        if (!filtered || workingBotIds(view, [row]).has(row.id)) {
          out.push(row)
        }
        continue
      }
      const byFolder = state.folders.has(row.folder.id)
      if (!byFolder && !state.global) {
        out.push(row)
        continue
      }
      const ids = workingBotIds(view, row.members)
      const members = row.members.filter((member) => ids.has(member.id))
      if (!members.length) {
        continue
      }
      if (members.length === row.members.length) {
        out.push(row)
        continue
      }
      const cached = narrowed.get(row.id)
      // Reuse a narrowed row only while the same source row still yields the same working members:
      // when the working bot changes (A -> B) the member list differs even though `row` is the same.
      if (cached?.source === row && sameMembers(cached.value.members, members)) {
        out.push(cached.value)
        continue
      }
      const value: NarrowedFolderRow = { ...row, members, all: row.members }
      narrowed.set(row.id, { source: row, value })
      out.push(value)
    }
    if (last.length === out.length && out.every((row, index) => row === last[index])) {
      return last
    }
    last = out
    return out
  }
}
