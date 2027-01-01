import React from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { TitleStatus } from './worktree-card-title-status'
import {
  useWorktreeLineProjectRepo,
  WORKTREE_LINE_ICON_WORKING_CUTOUT,
  WorktreeCardLineWorkingBadge,
  worktreeLineMark,
  worktreeLineWorkingPlacement
} from './WorktreeCardLineWorkingBadge'

type LineProps = { worktree: Worktree }

/** A one-line card's project badge, when Bot options show it. */
export function WorktreeCardLineProject({
  worktree,
  status = null
}: LineProps & { status?: TitleStatus | null }): React.JSX.Element | null {
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const repo = useWorktreeLineProjectRepo(display.projectBadge, worktree)
  if (!repo) {
    return null
  }
  const showWorking =
    worktreeLineWorkingPlacement({
      mark: worktreeLineMark(status),
      statusShown: display.status,
      hasProjectBadge: true,
      hasAgentIcon: display.agentIcon
    }) === 'project'
  return (
    <span data-worktree-card-line-project="" className="relative inline-flex shrink-0">
      {/* Hidden from screen readers: the hover card names the project; only the badge fades/masks. */}
      <span
        aria-hidden="true"
        data-window-marker-avatar=""
        className="inline-flex"
        style={showWorking ? WORKTREE_LINE_ICON_WORKING_CUTOUT : undefined}
      >
        <RepoMark repo={repo} />
      </span>
      {showWorking ? <WorktreeCardLineWorkingBadge /> : null}
    </span>
  )
}

/** The project's name under the card's title, when Bot options show it. */
export function WorktreeCardLineProjectName({ worktree }: LineProps): React.JSX.Element | null {
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const repo = useWorktreeLineProjectRepo(display.projectName, worktree)
  if (!repo) {
    return null
  }
  return (
    <span className="-mt-1 flex min-w-0 gap-1.5 pb-1 text-2xs text-muted-foreground">
      {/* As wide as the marks before the title, so the name starts under it. */}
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
