import { selectRepoWslHostEnvironmentId } from '@/components/sidebar/worktree-list/rows/repo-wsl-hosts-turned-off'
import { RepoScanUnavailableIndicator } from '@/components/sidebar/worktree-list/rows/RepoScanUnavailableIndicator'
import { WorktreeCardWslBridgeOfflineBadge } from '@/components/sidebar/workspace-card/identity/WorktreeCardWslBridgeOfflineBadge'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { rowControlGuards } from './RowHoverControls'

/** What a row says of its WSL project where no heading above does. */
export type ThreadWslMark = 'offline' | 'stopped'

/** The offline or stopped mark, on a row that lets clicks through everywhere else. */
export function ThreadRowWslMark({
  mark,
  worktree,
  repo
}: {
  mark: ThreadWslMark
  worktree: Worktree
  repo: Repo | null | undefined
}): React.JSX.Element {
  return (
    <span className="pointer-events-auto relative flex shrink-0 items-center" {...rowControlGuards}>
      {mark === 'offline' ? (
        <WorktreeCardWslBridgeOfflineBadge repo={repo} worktree={worktree} markInHeader={false} />
      ) : repo ? (
        <RepoScanUnavailableIndicator
          repo={repo}
          headerHostId={getRepoExecutionHostId(repo)}
          wslOnly
        />
      ) : null}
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
