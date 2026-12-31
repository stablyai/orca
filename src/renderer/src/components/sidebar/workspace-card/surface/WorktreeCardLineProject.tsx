import React from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

type LineProps = { worktree: Worktree }

function useLineProject(shown: boolean, worktree: Worktree): Repo | undefined {
  return useAppStoreKeyWhen(
    shown,
    'repos',
    (repos) => findRepoOfWorktree(repos, worktree),
    undefined
  )
}

/** A one-line card's project badge, when Bot options show it. */
export function WorktreeCardLineProject({ worktree }: LineProps): React.JSX.Element | null {
  const shown = useAppStoreKey('botSidebarView', (view) => view.workerDisplay.projectBadge)
  const repo = useLineProject(shown, worktree)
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

/** The project's name under the card's title, when Bot options show it. */
export function WorktreeCardLineProjectName({
  worktree,
  hasLineBot = false
}: LineProps & { hasLineBot?: boolean }): React.JSX.Element | null {
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const repo = useLineProject(display.projectName, worktree)
  if (!repo) {
    return null
  }
  return (
    <span className="-mt-1 flex min-w-0 gap-1.5 pb-1 text-2xs text-muted-foreground">
      {/* As wide as the marks before the title, so the name starts under it. */}
      {hasLineBot ? <span className="w-4 shrink-0" /> : null}
      {display.projectBadge ? <span className="w-4 shrink-0" /> : null}
      {display.agentIcon ? (
        <span data-worktree-card-line-agent-space="" className="w-3.5 shrink-0" />
      ) : null}
      <span className="hidden w-3 shrink-0 group-has-[button[data-ssh-target-label]]/worktree-card:w-4 group-has-[[data-ssh-target-label]]/worktree-card:block" />
      <span className="hidden w-3 shrink-0 group-has-[[data-runtime-host-mark]]/worktree-card:block" />
      <span data-worktree-card-line-project-name="" className="min-w-0 truncate">
        {repo.displayName}
      </span>
    </span>
  )
}
