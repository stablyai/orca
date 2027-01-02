import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import {
  getAzureDevOpsRepoRef,
  type AzureDevOpsRepoRef
} from '../../../azure-devops/repository-ref'

type LocalGitArgs = [] | [{ wslDistro?: string }]

export type RuntimeAzureDevOpsCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

/** The Azure DevOps project behind a registered repo's remote, for agent calls. */
export async function resolveAzureDevOpsRepoSelector(
  deps: RuntimeAzureDevOpsCommandsDeps,
  repoSelector: string
): Promise<AzureDevOpsRepoRef> {
  const repo = await deps.resolveRepo(repoSelector)
  const connectionId = getRepoRoutingConnectionId(repo)
  const ref = await getAzureDevOpsRepoRef(
    repo.path,
    connectionId,
    deps.getLocalGitArgs(repo)[0] ?? {}
  )
  if (!ref) {
    // On a remote host a null probe is loss of contact, never a verdict about the remote.
    throw new Error(
      connectionId
        ? 'Could not read the repo remote on its host, so the Azure DevOps project is unknown.'
        : 'This repo has no Azure DevOps remote.'
    )
  }
  return ref
}
