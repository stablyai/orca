import type { TaskPageGitHubQuietRefreshPreludeModel } from './use-task-page-github-quiet-refresh'
import { useEffect } from 'react'
import { runTaskPageGitHubQuietRefresh } from './task-page-github-quiet-refresh-run'
export function useTaskPageGitHubQuietRefreshEffect(model: TaskPageGitHubQuietRefreshPreludeModel) {
  const { quietRefreshNonce, quietRevalidateRoutingKey } = model
  // Single-flight quiet refresh retains pages and confirmed authority, with backoff/trailing work instead of filter skeletons.
  // Also re-enter when repo routing changes so unfinished authority is re-queued or re-run under the current route.
  useEffect(() => {
    return runTaskPageGitHubQuietRefresh(model)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quietRefreshNonce, quietRevalidateRoutingKey])
  return model
}
export type TaskPageGitHubQuietRefreshEffectModel = ReturnType<
  typeof useTaskPageGitHubQuietRefreshEffect
>
