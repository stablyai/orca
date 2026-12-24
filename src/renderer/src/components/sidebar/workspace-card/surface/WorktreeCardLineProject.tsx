import React from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** A one-line card's project, when Bot options show it. With no project the space stays, so names line up. */
export function WorktreeCardLineProject({
  worktree
}: {
  worktree: Worktree
}): React.JSX.Element | null {
  const shown = useAppStoreKey('botSidebarView', (view) => view.showWorkerProjectIcon)
  // Several computers may register one project id; only the worker's own computer names its icon.
  const repo = useAppStoreKeyWhen(
    shown,
    'repos',
    (repos) =>
      repos.find((each) => each.id === worktree.repoId && repoOwnsWorktreeHost(each, worktree)),
    undefined
  )
  if (!shown) {
    return null
  }
  // Hidden from screen readers: the row's details name the project.
  return (
    <span
      aria-hidden="true"
      data-worktree-card-line-project=""
      data-window-marker-avatar=""
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      {repo ? <RepoMark repo={repo} className="size-3.5" /> : null}
    </span>
  )
}
