import { EyeOff } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { canHideWorktreeHere, setWorktreesHidden } from '../../hidden-worktrees/set-worktree-hidden'

/** Hides the clicked workspace, or every hideable one in a multi-selection, from the sidebar. */
export function WorktreeHideMenuItem({
  worktrees,
  disabled
}: {
  worktrees: readonly Worktree[]
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const targets = worktrees.filter(canHideWorktreeHere)
  if (targets.length === 0) {
    return null
  }
  const name =
    targets.length === 1
      ? resolveWorktreeDisplayName(targets[0])
      : t('sidebar.hiddenWorktrees.selectionName', 'Selected workspaces ({{count}})', {
          count: targets.length
        })
  return (
    <DropdownMenuItem
      onSelect={() => void setWorktreesHidden(targets, true, name)}
      disabled={disabled}
    >
      <EyeOff className="size-3.5" />
      {t('sidebar.hiddenWorktrees.hideFromSidebar', 'Hide from Sidebar')}
    </DropdownMenuItem>
  )
}
