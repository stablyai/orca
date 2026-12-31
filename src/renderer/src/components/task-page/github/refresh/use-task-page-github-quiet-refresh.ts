import type { TaskPageGroups } from '../../task-page-groups'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useRef } from 'react'
import type { QuietRevalidateRunOwner } from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import { advanceTaskPageQuietRevalidateScope } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-revalidate'
export function useTaskPageGitHubQuietRefreshScope(
  groups: Pick<TaskPageGroups, 'githubMutations' | 'sourceState'>
) {
  const { githubWorkItemMutationQueryKey } = groups.githubMutations
  // Track routed repository scope separately from the mutation query key so stale-route writes are rejected while trailing drains for the same mutation query still fire.
  const quietRevalidateRoutingKey = groups.sourceState.sourceConsumedReposKey ?? ''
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

  return {
    quietRevalidateMountedRef,
    quietRevalidateOwnerRef,
    quietRevalidateScopeRef,
    quietRevalidateRoutingKey
  }
}
