import { useMemo } from 'react'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { FILE_EXPLORER_FULL_ROOT } from '../../../../../../shared/file-listing/file-explorer-display-root'
import {
  getExplorerDisplayRootOptions,
  resolveExplorerDisplayRootChoice
} from './file-explorer-display-root'
import { useFileExplorerBrowseWorktree } from './use-file-explorer-browse-worktree'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** The Files tab rooted at the worktree the switcher picked, falling back to the panel's own. */
export function useFileExplorerBrowsedRoot(props: {
  activeWorktreeId: string | null
  activeWorktree: Worktree | null
  savedRoot: Parameters<typeof resolveExplorerDisplayRootChoice>[1]
}): {
  /** The user is browsing a worktree other than the panel's own. */
  browsingOther: boolean
  /** The toolbar's switcher, or null when there's nothing else to switch to. */
  worktreeSwitcher: ReturnType<typeof useFileExplorerBrowseWorktree>['worktreeSwitcher']
  /** Display-root options; null while browsing, whose tree always shows its full root. */
  rootOptions: ReturnType<typeof getExplorerDisplayRootOptions>
  /** The resolved display-root choice, full root while browsing. */
  rootChoice: ReturnType<typeof resolveExplorerDisplayRootChoice>
  /** The browsed worktree's root, else the panel's own root. */
  worktreePath: string | null
  /** The tree and Git decorations follow the browsed worktree when one is picked. */
  explorerTreeId: string | null
} {
  const { activeWorktreeId, activeWorktree, savedRoot } = props
  const { browsedPath, browsingOther, browsedWorktreeId, worktreeSwitcher } =
    useFileExplorerBrowseWorktree({ activeWorktreeId, activeWorktree })
  // Sparse scoping belongs to the panel's own worktree; a browsed worktree shows its full root.
  const rootOptions = useMemo(
    () => (browsingOther ? null : getExplorerDisplayRootOptions(activeWorktree)),
    [activeWorktree, browsingOther]
  )
  const rootChoice = browsingOther
    ? FILE_EXPLORER_FULL_ROOT
    : resolveExplorerDisplayRootChoice(rootOptions, savedRoot)
  // A browsed worktree wins; otherwise the panel's own root, with the panel's host-aware rule.
  const worktreePath = browsedPath ?? workspaceFileRoot(activeWorktree)
  // Re-root the tree under the browsed worktree: a different tree id resets caches and reloads.
  const explorerTreeId = browsingOther && browsedWorktreeId ? browsedWorktreeId : activeWorktreeId
  return { browsingOther, worktreeSwitcher, rootOptions, rootChoice, worktreePath, explorerTreeId }
}
