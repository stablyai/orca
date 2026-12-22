import { basename } from '@/lib/path'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** The worktree row fields the picker needs; catalog rows satisfy this structurally. */
export type WorktreeRowLike = Pick<Worktree, 'id' | 'repoId' | 'path' | 'displayName'> & {
  branch?: string | null
  taskFolderRoot?: string
  hostId?: ExecutionHostId
}

/** One browsable worktree row in the explorer's worktree picker. */
export type ExplorerBrowseWorktreeChoice = {
  /** The worktree catalog id (`repoId::path`), or HOME_BROWSE_WORKTREE_ID for the bot's own. */
  id: string
  label: string
  /** Where the worktree lives on its host, so look-alike names stay distinguishable. */
  subtitle?: string
  /** Same execution host as the bot's worktree: reads and opens route through the same owner. */
  sameHost: boolean
  /** The bot's own worktree row, which restores the explorer's default root. */
  home?: true
}

/** The picker row that restores the bot's own worktree as the explorer root. */
export const HOME_BROWSE_WORKTREE_ID = 'home'

/** Below this many worktrees the picker shows no search field. */
export const BROWSE_WORKTREE_SEARCH_FROM = 6

/** Row label, the sidebar's own order: display name, else branch, else the path's folder. */
export function explorerBrowseWorktreeLabel(worktree: {
  displayName?: string | null
  branch?: string | null
  path?: string | null
}): string {
  const displayName = worktree.displayName?.trim()
  if (displayName) {
    return displayName
  }
  const branch = worktree.branch?.replace(/^refs\/heads\//, '').trim()
  if (branch) {
    return branch
  }
  const path = worktree.path?.trim()
  return path ? basename(path) : ''
}

function hostIdOf(worktree: { hostId?: ExecutionHostId } | null | undefined): ExecutionHostId {
  return worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID
}

/** A readable directory hint: the path's last segments, led by an ellipsis when cut, so the
 *  project folder at the tail stays visible even in a narrow menu. */
export function explorerBrowseWorktreeSubtitleHint(
  path: string | null | undefined,
  maxSegments = 2
): string | undefined {
  const value = path?.trim()
  if (!value) {
    return undefined
  }
  // Folder-workspace paths may keep Windows separators; split on both so the tail still holds.
  const segments = value.split(/[/\\]/).filter(Boolean)
  if (segments.length <= maxSegments) {
    return value
  }
  return `…/${segments.slice(-maxSegments).join('/')}`
}

/** Same execution host as the bot's worktree, so the panel's file owner serves both roots. */
export function explorerBrowseWorktreeSameHost(
  worktree: { hostId?: ExecutionHostId } | null | undefined,
  activeWorktree: { hostId?: ExecutionHostId } | null | undefined
): boolean {
  return hostIdOf(worktree) === hostIdOf(activeWorktree)
}

function buildBrowseChoices(
  activeWorktree: WorktreeRowLike,
  others: readonly WorktreeRowLike[],
  isSameOwner?: (row: WorktreeRowLike) => boolean
): ExplorerBrowseWorktreeChoice[] {
  const activePath = activeWorktree.path ?? activeWorktree.taskFolderRoot
  const choices: ExplorerBrowseWorktreeChoice[] = [
    {
      id: HOME_BROWSE_WORKTREE_ID,
      label: explorerBrowseWorktreeLabel(activeWorktree) || basename(activePath ?? '') || '—',
      subtitle: activePath,
      sameHost: true,
      home: true
    }
  ]
  const rows = others
    .filter((row) => row.id !== activeWorktree.id)
    .map((row) => ({
      row,
      sameHost: isSameOwner ? isSameOwner(row) : explorerBrowseWorktreeSameHost(row, activeWorktree)
    }))
    .sort((a, b) => Number(b.sameHost) - Number(a.sameHost))
  for (const { row, sameHost } of rows) {
    const path = row.taskFolderRoot ?? row.path
    choices.push({
      id: row.id,
      label: explorerBrowseWorktreeLabel(row) || basename(path ?? '') || row.id,
      subtitle: path,
      sameHost
    })
  }
  return choices
}

/** The picker's rows: the bot's own worktree first, then the repo's others, same host first. */
export function collectExplorerBrowseChoices(args: {
  activeWorktree: WorktreeRowLike | null
  repoWorktrees: readonly WorktreeRowLike[] | undefined
  /** Resolves whether a candidate row serves files through the panel's own file owner. */
  isSameOwner?: (row: WorktreeRowLike) => boolean
}): ExplorerBrowseWorktreeChoice[] {
  const { activeWorktree, repoWorktrees, isSameOwner } = args
  if (!activeWorktree) {
    return []
  }
  return buildBrowseChoices(activeWorktree, repoWorktrees ?? [], isSameOwner)
}

/** Catalog rows behind the bot's chat-linked worktree ids, in chat order. An id the catalog no
 *  longer holds — a workspace the host cleaned — leaves no row, so the picker stays provable. */
export function collectExplorerBotChatCandidateRows(args: {
  activeWorktreeId: string | null
  chatWorktreeIds: ReadonlySet<string>
  /** Resolves a chat-linked worktree id against the host's catalog; null when it is gone. */
  findRow: (id: string) => WorktreeRowLike | null
}): WorktreeRowLike[] {
  const { activeWorktreeId, chatWorktreeIds, findRow } = args
  const rows: WorktreeRowLike[] = []
  const seen = new Set<string>(activeWorktreeId ? [activeWorktreeId] : [])
  for (const id of chatWorktreeIds) {
    if (seen.has(id)) {
      continue
    }
    const row = findRow(id)
    if (!row) {
      continue
    }
    seen.add(row.id)
    rows.push(row)
  }
  return rows
}

/** The picker's rows for a bot's home panel: its own worktree first, then the worktrees its
 *  chats created, same owner first. Nothing a chat of another bot offered appears here. */
export function collectExplorerBotChatBrowseChoices(args: {
  activeWorktree: WorktreeRowLike | null
  /** Catalog rows behind the bot's chats, already excluding the panel's own worktree. */
  candidates: readonly WorktreeRowLike[]
  isSameOwner?: (row: WorktreeRowLike) => boolean
}): ExplorerBrowseWorktreeChoice[] {
  const { activeWorktree, candidates, isSameOwner } = args
  if (!activeWorktree) {
    return []
  }
  return buildBrowseChoices(activeWorktree, candidates, isSameOwner)
}

/** The catalog row behind a remembered pick; null restores the bot's own worktree. */
export function resolveExplorerBrowseWorktree(
  pickedId: string | null | undefined,
  activeWorktreeId: string | null | undefined,
  repoWorktrees: readonly WorktreeRowLike[] | undefined
): WorktreeRowLike | null {
  if (!pickedId || pickedId === HOME_BROWSE_WORKTREE_ID) {
    return null
  }
  if (pickedId === activeWorktreeId) {
    return null
  }
  return repoWorktrees?.find((row) => row.id === pickedId) ?? null
}

/** The root the explorer reads for a browsed worktree, matching the panel's own root order. */
export function explorerBrowseWorktreePath(
  worktree: {
    taskFolderRoot?: string
    path?: string
    hostId?: ExecutionHostId
  } | null
): string | null {
  if (!worktree) {
    return null
  }
  // The panel's own root follows the host-aware rule (paired hosts read from the Git checkout),
  // so a browsed worktree must use the same rule or the two roots disagree.
  return worktree.hostId && worktree.hostId !== LOCAL_EXECUTION_HOST_ID
    ? (worktree.path ?? null)
    : (worktree.taskFolderRoot ?? worktree.path ?? null)
}
