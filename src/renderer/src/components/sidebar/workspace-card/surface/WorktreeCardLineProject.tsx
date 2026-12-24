import React from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** A one-line card's project badge, when Bot options show it. */
export function WorktreeCardLineProject({
  worktree
}: {
  worktree: Worktree
}): React.JSX.Element | null {
  const shown = useAppStoreKey('botSidebarView', (view) => view.workerDisplay.projectBadge)
  // Several computers may register one project id; only the worker's own computer names its badge.
  const repo = useAppStoreKeyWhen(
    shown,
    'repos',
    (repos) =>
      repos.find((each) => each.id === worktree.repoId && repoOwnsWorktreeHost(each, worktree)),
    undefined
  )
  if (!repo) {
    return null
  }
  // Hidden from screen readers: the hover card names the project.
  return (
    <span
      aria-hidden="true"
      data-worktree-card-line-project=""
      data-window-marker-avatar=""
      className="inline-flex shrink-0"
    >
      <RepoMark repo={repo} />
    </span>
  )
}
