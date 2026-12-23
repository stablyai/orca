import type { TaskPageGitHubLandingRefreshModel } from './use-task-page-github-landing-refresh'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useRef } from 'react'
import type { QuietRevalidateRunOwner } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-state'
import { advanceTaskPageQuietRevalidateScope } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-revalidate'
import { useTaskPageGitHubQuietRefreshEffect } from './use-task-page-github-quiet-refresh-effect'
export type TaskPageGitHubQuietRefreshPreludeModel = ReturnType<
  typeof useTaskPageGitHubQuietRefreshPrelude
>
export function useTaskPageGitHubQuietRefreshPrelude(model: TaskPageGitHubLandingRefreshModel) {
  const { githubWorkItemMutationQueryKey, sourceConsumedReposKey } = model
  // Include routed repository scope so an in-flight quiet run cannot write under a stale resume key after routing changes.
  const quietRevalidateScopeKey = `${githubWorkItemMutationQueryKey}\0${sourceConsumedReposKey ?? ''}`
  // Nonce rerenders must preserve shared in-flight/trailing bookkeeping; track true unmount only.
  const quietRevalidateMountedRef = useMountedRef()
  const quietRevalidateOwnerRef = useRef<QuietRevalidateRunOwner>({})
  const quietRevalidateScopeRef = useRef({
    queryKey: quietRevalidateScopeKey,
    generation: 0
  })
  // Revalidation may run before a passive effect observes a new key.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  quietRevalidateScopeRef.current = advanceTaskPageQuietRevalidateScope(
    quietRevalidateScopeRef.current,
    quietRevalidateScopeKey
  )

  // Why: dedicated quiet revalidate path (K23) — never tasksFiltering / skeleton,
  // never blanks pages, never bumps taskRefreshNonce. Single-flight with backoff
  // trailing; never clear confirmed authority (K21).
  return {
    ...model,
    quietRevalidateMountedRef,
    quietRevalidateOwnerRef,
    quietRevalidateScopeRef,
    quietRevalidateScopeKey
  }
}
export function useTaskPageGitHubQuietRefresh(model: TaskPageGitHubLandingRefreshModel) {
  const preludeModel = useTaskPageGitHubQuietRefreshPrelude(model)
  return useTaskPageGitHubQuietRefreshEffect(preludeModel)
}
export type TaskPageGitHubQuietRefreshModel = ReturnType<typeof useTaskPageGitHubQuietRefresh>
