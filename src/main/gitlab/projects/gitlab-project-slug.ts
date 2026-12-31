import {
  hasHostedReviewLocalGitOptions,
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import { getGlabKnownHosts } from './gitlab-known-host-probe'
import { getProjectRef } from './gitlab-project-ref-resolution'
import type { ProjectRef } from './project-ref-parser'

/** Forge detection probes GitLab first on every PR status check; keep it off the MR lookup graph. */
export async function getProjectSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<ProjectRef | null> {
  const localGitOptions = hasHostedReviewLocalGitOptions(options)
    ? [getHostedReviewLocalGitOptions(options)]
    : []
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions[0])
  return getProjectRef(repoPath, knownHosts, connectionId, ...localGitOptions)
}
