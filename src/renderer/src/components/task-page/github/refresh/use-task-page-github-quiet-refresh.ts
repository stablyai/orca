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
  // Track routed repository scope separately from the mutation query key so stale-route writes are rejected while trailing drains for the same mutation query still fire.
  const quietRevalidateRoutingKey = sourceConsumedReposKey ?? ''
  // Nonce rerenders must preserve shared in-flight/trailing bookkeeping; track true unmount only.
  const quietRevalidateMountedRef = useMountedRef()
  const quietRevalidateOwnerRef = useRef<QuietRevalidateRunOwner>({})
  const quietRevalidateScopeRef = useRef({
    queryKey: githubWorkItemMutationQueryKey,
    routingKey: quietRevalidateRoutingKey,
    generation: 0
  })
  // Revalidation may run before a passive effect observes a new key.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  quietRevalidateScopeRef.current = advanceTaskPageQuietRevalidateScope(
    quietRevalidateScopeRef.current,
    githubWorkItemMutationQueryKey,
    quietRevalidateRoutingKey
  )

  // Why: dedicated quiet revalidate path (K23) — never tasksFiltering / skeleton,
  // never blanks pages, never bumps taskRefreshNonce. Single-flight with backoff
  // trailing; never clear confirmed authority (K21).
  return {
    ...model,
    quietRevalidateMountedRef,
    quietRevalidateOwnerRef,
    quietRevalidateScopeRef,
    quietRevalidateRoutingKey
  }
}
export function useTaskPageGitHubQuietRefresh(model: TaskPageGitHubLandingRefreshModel) {
  const preludeModel = useTaskPageGitHubQuietRefreshPrelude(model)
  return useTaskPageGitHubQuietRefreshEffect(preludeModel)
}
export type TaskPageGitHubQuietRefreshModel = ReturnType<typeof useTaskPageGitHubQuietRefresh>
