import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import type { HostedRemote } from './hosted-remote-url'

/** The GitHub Enterprise repository a remote names, when `gh` is signed in to its host. */
export async function resolveEnterpriseGitHubRemote(
  repoPath: string,
  remoteUrl: string,
  options: LocalGitExecOptions = {}
): Promise<HostedRemote | null> {
  // A static import would close a cycle through the local Git provider.
  const { getEnterpriseGitHubRepoSlugForRemoteUrl } =
    await import('../../github/repositories/github-enterprise-repository')
  const slug = await getEnterpriseGitHubRepoSlugForRemoteUrl(repoPath, remoteUrl, null, options)
  return slug ? { host: slug.host, path: `${slug.owner}/${slug.repo}`, provider: 'github' } : null
}
