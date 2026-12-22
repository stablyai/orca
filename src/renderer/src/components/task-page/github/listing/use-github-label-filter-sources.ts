import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubLabelSource } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { TaskPageRepoSourceState } from '@/components/task-page/task-page-cache-selectors'

/** Every selected repo's label source, each read from the host that owns the repo. */
export function useGitHubLabelFilterSources(
  perRepoSourceState: readonly TaskPageRepoSourceState[],
  kind: 'prs' | 'issues'
): GitHubLabelSource[] {
  const rows = perRepoSourceState.flatMap(({ repoId, hostId, sources }) => {
    const repository = sources?.[kind]
    return repository ? [{ repoId, hostId, repository }] : []
  })
  const environmentIds = useAppStoreFields(
    ['repos', 'settings'],
    useShallow((state) =>
      rows.map(({ repoId, hostId }) => {
        const target = getGitHubRepoRoutingTarget(state, repoId, null, hostId)
        return target.kind === 'environment' ? target.environmentId : null
      })
    )
  )
  return rows.map(({ repository }, index) => ({
    repository,
    target: runtimeTargetForOwnerEnvironment(environmentIds[index])
  }))
}
