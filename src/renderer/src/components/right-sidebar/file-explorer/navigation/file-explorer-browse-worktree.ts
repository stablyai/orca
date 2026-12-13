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

/** Same execution host as the bot's worktree, so the panel's file owner serves both roots. */
export function explorerBrowseWorktreeSameHost(
  worktree: { hostId?: ExecutionHostId } | null | undefined,
  activeWorktree: { hostId?: ExecutionHostId } | null | undefined
): boolean {
  return hostIdOf(worktree) === hostIdOf(activeWorktree)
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
  const others = (repoWorktrees ?? []).filter((row) => row.id !== activeWorktree.id)
  const rows = others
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
  } | null
): string | null {
  return worktree ? (worktree.taskFolderRoot ?? worktree.path ?? null) : null
}
