import type { AppStateView } from '@/store/retained-views/app-state-view'
import { botHostTarget } from '@/lib/bot-hosts'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { WindowOwnershipSnapshot } from '../../../../shared/window-ownership/window-claims'
import {
  getWindowOwnershipSnapshot,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { botHomeFeedAgentStatusEntries } from './home-chat/bot-feed-home-status-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotAskPermissions } from './folders/bot-folder-attention'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'

/** One fold snapshot: every folder's `folded` at a moment (S-FOLD-8: folder level only). */
export type FoldSnap = ReadonlyMap<string, boolean>

/** What the list is filtered to: `global` is G (every folder, working bots), `folders` is F(x)
 *  (those folders only). Both can be on at once; a folder in `folders` follows F before G.
 *  Each source keeps its own snapshot (S-FOLD-1): S0_N at the first entry from N, S0_G when G was
 *  entered, S0_F(a) per folder when its F was entered. `col` records that 全部收起 rewrote them to
 *  COL (R17) so a one-source exit replays nothing (R18); entering any new source clears it (R18:
 *  不重放 lasts until the next source is entered). `pending` is a restore not yet landed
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

/** A failed restore still pending keeps its base when the user opens more folders inside a filter:
 *  the replay is widened to `opened` so the retry does not fold those folders back (WC-1). */
export function widenPending(
  pending: FoldWrite | null | undefined,
  opened: ReadonlySet<string>
): FoldWrite | null | undefined {
  if (!pending || !opened.size) {
    return pending
  }
  const replay = new Set(pending.replay)
  for (const id of opened) {
    replay.add(id)
  }
  return { base: pending.base, replay }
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

/** A row is a live `working` row only when it is not a restart-restored placeholder: hydrated
 *  nonterminal rows are immediately stale (`restoredUnconfirmed`), and the projection's activity
 *  flags skip them too. One rule for the folder dot (`useFolderRunning`) and the G/F filter. */
export function isConfirmedWorking(
  row: { readonly state: AgentStatusEntry['state']; readonly restoredUnconfirmed?: boolean }
): boolean {
  return row.state === 'working' && row.restoredUnconfirmed !== true
}

/** Bots whose home has a live working status row; paused bots never run. A home this window does not
 *  own keeps no rows in this store, so its rows are read from the host's live session feed — the
 *  same split `useFolderRunning` (the folder dot badge) uses, so the dot and the filter agree. */
export function workingBotIds(
  view: AppStateView,
  members: readonly Entry[],
  ownership: WindowOwnershipSnapshot = getWindowOwnershipSnapshot()
): Set<string> {
  const out = new Set<string>()
  const statuses = view.getState().agentStatusByPaneKey
  for (const member of members) {
    if (member.kind !== 'bot' || member.bot.paused) {
      continue
    }
    const homeKey = folderWorkspaceKey(member.home.id)
    const rows = isWorkspaceOwnedByThisWindow(homeKey, member.bot.hostId, ownership)
      ? statuses.projection.entries(homeKey, statuses)
      : botHomeFeedAgentStatusEntries(
          getStructuredAgentSessionStatusFeed(botHostTarget(member.bot.hostId)).getSnapshot(),
          homeKey
        )
    if (rows.some(isConfirmedWorking)) {
      out.add(member.id)
    }
  }
  return out
}

/** Folders with at least one working bot among `rows`: the folders that G unfolds. Only working
 *  hits count (S-DOT-7 ④: a folder kept for needs-you alone is not unfolded). */
export function hitFolderIds(view: AppStateView, rows: readonly FolderListRow[]): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.kind === 'folder' && workingBotIds(view, rowMembers(row)).size > 0) {
      ids.add(row.folder.id)
    }
  }
  return ids
}

/** Which of `members` show a needs-you badge right now (> 0): the folder question badge's own
 *  source (`botNeedsYouCount`), so G's S-DOT-7 keep rule can never keep a folder with no badge. */
export type NeedsYouProbe = (members: readonly Entry[]) => ReadonlySet<string>

/** Builds the probe from the permissions set the sidebar already collects: a bot counts when its
 *  shared needs-you read is > 0. Keyed by entry id, the id the reader filters on. */
export function needsYouProbe(
  permissions: BotAskPermissions,
  countOf: (bot: Bot, permissions: BotAskPermissions) => number,
  pinnedOwn?: ReadonlySet<string>
): NeedsYouProbe {
  return (members) => {
    const out = new Set<string>()
    for (const member of members) {
      // A pinned bot shows its question badge on its own Pinned row, not on the folder row
      // (BotFolderRow's `asking` excludes it), so it must not keep the folder under G either.
      if (pinnedOwn?.has(member.id)) {
        continue
      }
      if (member.kind === 'bot' && !member.bot.paused && countOf(member.bot, permissions) > 0) {
        out.add(member.id)
      }
    }
    return out
  }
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
 *  or open; S-DOT-2). A folder without a hit is dropped whole when it follows G (unless kept by
 *  S-DOT-7 for a needs-you badge), and stays as an empty-member row when it follows F(a)
 *  (S-RING-3 / S-EXIT-4: its pressed 0 spinner badge is the exit). A narrowed row keeps its full
 *  members in `all`, so size and badge counts do not shrink. While nothing is filtered the same
 *  `rows` array comes back, so the store snapshot keeps its identity. */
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
  grouped?: FolderKeyIndex,
  needsYou?: NeedsYouProbe
): () => readonly FolderListRow[] {
  let last: readonly FolderListRow[] = rows
  const narrowed = new Map<string, { source: FolderRow<Entry>; value: NarrowedFolderRow }>()
  // Reuse a narrowed row only while the same source row still yields the same members: when the
  // working bot changes (A -> B), or a badge-only row gains or loses its members, the list differs.
  const narrow = (row: FolderRow<Entry>, members: Entry[]): NarrowedFolderRow => {
    const cached = narrowed.get(row.id)
    if (cached?.source === row && sameMembers(cached.value.members, members)) {
      return cached.value
    }
    const value: NarrowedFolderRow = { ...row, members, all: row.members }
    narrowed.set(row.id, { source: row, value })
    return value
  }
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
      // F(a): the folder itself follows F only — S-DOT-7 ⑧. With no hit the folder row stays in
      // the list with an empty member area (S-RING-3 rewrite / S-EXIT-4), so its pressed 0
      // spinner badge is still there to click; `all` keeps every member for size and badges.
      if (byFolder) {
        const fIds = workingBotIds(view, row.members)
        const fMembers = row.members.filter((member) => fIds.has(member.id))
        out.push(fMembers.length === row.members.length ? row : narrow(row, fMembers))
        continue
      }
      const ids = workingBotIds(view, row.members)
      const members = row.members.filter((member) => ids.has(member.id))
      if (!members.length) {
        // S-DOT-7: under G a folder with no working bot stays as a badge-only row when a member
        // shows a needs-you badge (question count > 0): full members in `all` (size and badge
        // counts keep reading them), no member rows, folded state left as the rows draw it.
        if (needsYou && needsYou(row.members).size > 0) {
          out.push(narrow(row, []))
        }
        continue
      }
      if (members.length === row.members.length) {
        out.push(row)
        continue
      }
      out.push(narrow(row, members))
    }
    if (last.length === out.length && out.every((row, index) => row === last[index])) {
      return last
    }
    last = out
    return out
  }
}
