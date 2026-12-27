import type React from 'react'
import { useWslHostDistro, WslHostMark } from '@/components/wsl-host-mark/WslHostMark'
import { cn } from '@/lib/class-names'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { COMPACT_TREE_REVEAL } from '../../worktree-list/rows/compact-tree-reveal'
import { WorktreeHostContextBadge } from './WorktreeHostContextBadge'

export function CardHostBadge({
  card,
  label,
  dropAtNarrow = false,
  revealWhenNarrow = false
}: {
  card: Pick<WorktreeCardController, 'worktree' | 'repo'>
  label: string
  dropAtNarrow?: boolean
  revealWhenNarrow?: boolean
}): React.JSX.Element {
  const wslDistro = useWslHostDistro(getWorktreeExecutionHostId(card.worktree, card.repo))
  return (
    <span
      data-worktree-card-host-badge=""
      data-drop-at-narrow={dropAtNarrow ? '' : undefined}
      className={cn(
        'inline-flex shrink-0',
        dropAtNarrow && '@max-[260px]/card-body:hidden',
        revealWhenNarrow && COMPACT_TREE_REVEAL
      )}
    >
      {wslDistro ? <WslHostMark distro={wslDistro} /> : <WorktreeHostContextBadge label={label} />}
    </span>
  )
}
