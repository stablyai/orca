import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubLabelSource } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeGhAccountBinding } from '../../../../../../shared/github/accounts/account-binding'
import type { TaskPageRepoSourceState } from '@/components/task-page/task-page-cache-selectors'

/** Every selected repo's label source, each read from its owning host with its bound account. */
export function useGitHubLabelFilterSources(
  perRepoSourceState: readonly TaskPageRepoSourceState[],
  kind: 'prs' | 'issues'
): GitHubLabelSource[] {
  const rows = perRepoSourceState.flatMap(({ repoId, repoPath, hostId, sources }) => {
    const repository = sources?.[kind]
    return repository ? [{ repoId, repoPath, hostId, repository }] : []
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
  const accounts = useAppStoreKey(
    'repos',
    useShallow((repos) =>
      rows.map(
        ({ repoId, hostId }) =>
          repos.find((repo) => repoMatchesHostIdentity(repo, repoId, hostId))?.ghAccount
      )
    )
  )
  return rows.map(({ repoId, repoPath, hostId, repository }, index) => {
    const account = normalizeGhAccountBinding(accounts[index])
    return {
      repository,
      target: runtimeTargetForOwnerEnvironment(environmentIds[index]),
      ...(account ? { boundRepo: { id: repoId, path: repoPath, hostId, account } } : {})
    }
  })
}
