import { useMemo } from 'react'
import { EyeOff } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { isDefaultBranchWorkspace } from '../../../../../shared/worktree/visibility/workspace-kinds'
import { hideDefaultBranchWorkspaces } from './default-branch-visibility-actions'
import { isWorktreeListingDecidedByDefaultBranchHide } from '../worktree-list/listing/worktree-filter-visibility'

/** On a shown default-branch row: the way back to hiding it, without opening Workspace options. */
export function HideDefaultBranchMenuItem({
  worktree,
  repo,
  disabled
}: {
  worktree: Worktree
  repo: Repo | null
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const hidden = useAppStore((s) => s.hideDefaultBranchWorkspace)
  // Only offer it where hiding would remove this row; a project's only checkout stays listed.
  const hideable = useMemo(
    () =>
      !hidden &&
      isDefaultBranchWorkspace(worktree, repo ?? undefined) &&
      isWorktreeListingDecidedByDefaultBranchHide(worktree),
    [hidden, repo, worktree]
  )
  if (!hideable) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={hideDefaultBranchWorkspaces} disabled={disabled}>
      <EyeOff className="size-3.5" />
      {t('sidebar.defaultBranchHiddenNotice.hideMenuItem', 'Hide Default Branch')}
    </DropdownMenuItem>
  )
}
