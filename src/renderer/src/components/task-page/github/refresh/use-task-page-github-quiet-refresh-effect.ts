import { useEffect } from 'react'
import {
  runTaskPageGitHubQuietRefresh,
  type TaskPageGitHubQuietRefreshGroups
} from './task-page-github-quiet-refresh-run'
export function useTaskPageGitHubQuietRefreshEffect(groups: TaskPageGitHubQuietRefreshGroups) {
  const { quietRefreshNonce } = groups.githubLoad
  // Single-flight quiet refresh retains pages and confirmed authority, with backoff/trailing work instead of filter skeletons.
  useEffect(() => {
    return runTaskPageGitHubQuietRefresh(groups)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quietRefreshNonce])
}
