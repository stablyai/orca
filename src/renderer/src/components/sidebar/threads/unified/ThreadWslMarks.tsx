import { selectRepoWslHostEnvironmentId } from '@/components/sidebar/worktree-list/rows/repo-wsl-hosts-turned-off'
import { RepoScanUnavailableIndicator } from '@/components/sidebar/worktree-list/rows/RepoScanUnavailableIndicator'
import { WorktreeCardWslBridgeOfflineBadge } from '@/components/sidebar/workspace-card/identity/WorktreeCardWslBridgeOfflineBadge'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { rowControlGuards } from './RowHoverControls'

/** An offline workspace's mark and menu, on a row that lets clicks through everywhere else. */
export function ThreadOfflineMark({
  worktree,
  repo
}: {
  worktree: Worktree
  repo: Repo | null | undefined
}): React.JSX.Element {
  return (
    <span className="pointer-events-auto relative flex shrink-0 items-center" {...rowControlGuards}>
      <WorktreeCardWslBridgeOfflineBadge repo={repo} worktree={worktree} markInHeader={false} />
    </span>
  )
}

/** A project heading's offline or stopped mark; other projects mount nothing. */
export function ThreadHeadingWslMark({
  repo,
  offline
}: {
  repo: Repo
  offline: boolean
}): React.JSX.Element | null {
  const stopped = useAppStoreEntry('detectedWorktreesByRepo', repo.id, (detected) =>
    Boolean(detected?.wslDistroStopped)
  )
  const onWslHost = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => selectRepoWslHostEnvironmentId({ runtimeEnvironments }, repo) !== null
  )
  return offline || stopped || onWslHost ? (
    <RepoScanUnavailableIndicator repo={repo} wslOnly />
  ) : null
}
