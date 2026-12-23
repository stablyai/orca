import { FolderGit2, GitBranch } from 'lucide-react'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'

type WorkerLine = {
  worktree: Pick<Worktree, 'displayName'>
  lineTask?: { title: string }
}

export function botWorktreeDetails(
  { worktree, lineTask }: WorkerLine,
  branch: string,
  fallback: string
) {
  const name = worktree.displayName?.trim()
  const title = lineTask?.title.trim() || fallback || name || branch
  return {
    title,
    branch: branch !== title ? branch : '',
    name: name !== title && name !== branch ? name : ''
  }
}

export function BotWorktreeDetails({
  details: { branch, name }
}: {
  details: ReturnType<typeof botWorktreeDetails>
}) {
  const t = useTranslate()
  if (!branch && !name) {
    return null
  }

  const Icon = branch ? GitBranch : FolderGit2
  return (
    <div className="-mt-1 flex min-w-0 items-start gap-1.5 pb-1 text-2xs leading-4 text-worktree-sidebar-foreground/75">
      <Icon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 wrap-anywhere">
        {branch && (
          <>
            <span className="sr-only">
              {t('auto.components.sidebar.WorktreeCardStatusSlot.branchIdentity', 'Branch')}{' '}
            </span>
            <bdi className="font-mono">{branch}</bdi>
          </>
        )}
        {branch && name && <span aria-hidden="true"> · </span>}
        {name && <bdi>{name}</bdi>}
      </div>
    </div>
  )
}
