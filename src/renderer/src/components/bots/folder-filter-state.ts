import type { AppStateView } from '@/store/retained-views/app-state-view'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderRow } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

/** One fold snapshot: every folder's `folded` at a moment (S-FOLD-8: folder level only). */
export type FoldSnap = ReadonlyMap<string, boolean>

/** What the list is filtered to: `global` is G (every folder, working bots), `folders` is F(x)
 *  (those folders only). Both can be on at once; a folder in `folders` follows F before G.
 *  Each source keeps its own snapshot (S-FOLD-1): S0_N at the first entry from N, S0_G when G was
 *  entered, S0_F(a) per folder when its F was entered. `col` records that 全部收起 rewrote them to
 *  COL (R17) so a one-source exit replays nothing (R18). `pending` is a restore not yet landed
 *  (failed save), retried until it does. */
export type FolderFilterState = {
  readonly global: boolean
  readonly folders: ReadonlySet<string>
  /** Absent fields read as: no snapshot, nothing rewritten, nothing pending. */
  readonly snapN?: FoldSnap | null
  readonly snapG?: FoldSnap | null
  readonly snapF?: ReadonlyMap<string, FoldSnap>
  readonly col?: boolean
  readonly pending?: FoldWrite | null
  /** Legacy single-snapshot field kept optional so older state literals (tests) still typecheck. */
  readonly snap?: FoldSnap | null
}

/** A fold restore: the snapshot to apply, then the folders a still-active source unfolds again. */
export type FoldWrite = {
  readonly base: FoldSnap
  readonly replay: ReadonlySet<string>
}

export const NO_FILTER: FolderFilterState = {
  global: false,
  folders: new Set<string>(),
  snapN: null,
  snapG: null,
  snapF: new Map<string, FoldSnap>(),
  col: false,
  pending: null
}

export function isFiltering(state: Pick<FolderFilterState, 'global' | 'folders'>): boolean {
  return state.global || state.folders.size > 0
}

/** The state after leaving to `next`: a single-source exit restores that source's own snapshot and
 *  replays the sources still active (S-FOLD-2 / S-FOLD-6); reaching N restores S0_N and drops
 *  every snapshot (S-FOLD-9: each source only ever touches its own). */
export function leaveSources(
  state: FolderFilterState,
  next: Pick<FolderFilterState, 'global' | 'folders'>,
  gReplayIds: ReadonlySet<string>
): { readonly state: FolderFilterState; readonly write: FoldWrite | null } {
  const snapF = state.snapF ?? new Map<string, FoldSnap>()
  if (!isFiltering(next)) {
    const write = state.snapN ? { base: state.snapN, replay: new Set<string>() } : null
    return { state: { ...NO_FILTER, folders: next.folders, pending: write }, write }
  }
  const leftG = state.global && !next.global
  const leftF = [...state.folders].find((id) => !next.folders.has(id))
  const base = (leftG ? state.snapG : leftF !== undefined ? snapF.get(leftF) : null) ?? state.snapN
  const replay = new Set<string>()
  if (!state.col) {
    if (next.global) {
      for (const id of gReplayIds) {
        replay.add(id)
      }
    }
    for (const id of next.folders) {
      replay.add(id)
    }
  }
  const keptF = new Map<string, FoldSnap>()
  for (const [id, snap] of snapF) {
    if (next.folders.has(id)) {
      keptF.set(id, snap)
    }
  }
  const write = base ? { base, replay } : null
  return {
    state: {
      global: next.global,
      folders: next.folders,
      snapN: state.snapN ?? null,
      snapG: next.global ? (state.snapG ?? null) : null,
      snapF: keptF,
      col: state.col ?? false,
      pending: write
    },
    write
  }
}

/** The fold map a restore write must leave: `base` everywhere, then `replay` opened. */
export function targetFolds(write: FoldWrite): Map<string, boolean> {
  const target = new Map(write.base)
  for (const id of write.replay) {
    target.set(id, false)
  }
  return target
}

/** Every folder id the snapshots know, all folded: the COL snapshot (S-COL-10). */
export function colSnapshot(sources: readonly (FoldSnap | null | undefined)[]): FoldSnap {
  const col = new Map<string, boolean>()
  for (const snap of sources) {
    for (const id of snap?.keys() ?? []) {
      col.set(id, true)
    }
  }
  return col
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
