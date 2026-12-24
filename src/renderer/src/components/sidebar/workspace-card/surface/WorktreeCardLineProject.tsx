import React from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../../shared/repository/repo-types'

/** A one-line card's project, when Bot options show it. With no project the space stays, so names line up. */
export function WorktreeCardLineProject({
  repo
}: {
  repo: Repo | undefined
}): React.JSX.Element | null {
  const shown = useAppStoreKey('botSidebarView', (view) => view.showWorkerProjectIcon)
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
