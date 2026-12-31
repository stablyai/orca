import { useEffect } from 'react'
import {
  runTaskPageGitHubQuietRefresh,
  type TaskPageGitHubQuietRefreshGroups
} from './task-page-github-quiet-refresh-run'
export function useTaskPageGitHubQuietRefreshEffect(groups: TaskPageGitHubQuietRefreshGroups) {
  const { quietRefreshNonce } = groups.githubLoad
  const { quietRevalidateRoutingKey } = groups.quietRefresh
  // Single-flight quiet refresh retains pages and confirmed authority, with backoff/trailing work instead of filter skeletons.
  // Also re-enter when repo routing changes so unfinished authority is re-queued or re-run under the current route.
  useEffect(() => {
    return runTaskPageGitHubQuietRefresh(groups)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quietRefreshNonce, quietRevalidateRoutingKey])
}
