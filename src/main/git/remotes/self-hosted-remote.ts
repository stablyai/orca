import type { GitHubHostAuthBatch } from '../../github/repositories/github-enterprise-repository'
import { parseGitLabProjectRefCandidate } from '../../gitlab/projects/project-ref-parser'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { resolveEnterpriseGitHubRemote } from './enterprise-github-remote'
import type { HostedRemote } from './hosted-remote-url'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

type ForgeRemoteResolver = (
  repoPath: string,
  remoteName: string,
  options: LocalGitExecOptions
) => Promise<HostedRemote | null>

/** The caller brings the lookup for forges whose own code builds on this folder. */
export type ForgeRemoteResolvers = { azureDevOps: ForgeRemoteResolver; gitea: ForgeRemoteResolver }
export type WebRemoteOptions = LocalGitExecOptions & { forgeRemotes?: ForgeRemoteResolvers }

/** The repository a remote names on a server that the caller, `gh` or `glab` knows. */
export async function resolveSelfHostedRemote(
  repoPath: string,
  remoteName: string,
  remoteUrl: string,
  options: WebRemoteOptions = {},
  batch?: GitHubHostAuthBatch
): Promise<HostedRemote | null> {
  return (
    (await options.forgeRemotes?.azureDevOps(repoPath, remoteName, options)) ??
    (await resolveEnterpriseGitHubRemote(repoPath, remoteUrl, options, batch)) ??
    (await resolveSelfManagedGitLabRemote(repoPath, remoteName, remoteUrl, options)) ??
    // Last, because it matches on the hostname alone, which another forge can share.
    (await options.forgeRemotes?.gitea(repoPath, remoteName, options)) ??
    null
  )
}

async function resolveSelfManagedGitLabRemote(
  repoPath: string,
  remoteName: string,
  remoteUrl: string,
  repoOptions: LocalGitExecOptions
): Promise<HostedRemote | null> {
  // Asking glab can take seconds, so skip remotes that no answer could make a GitLab project.
  if (!parseGitLabProjectRefCandidate(remoteUrl)) {
    return null
  }
  // glab runs where the repository is: a WSL path names its distro even when the options do not.
  const wslDistro = wslDistroForCommand(repoPath) ?? repoOptions.wslDistro
  const options = { ...repoOptions, ...(wslDistro ? { wslDistro } : {}) }
  // Static imports would close a cycle through the local Git provider.
  const { getGlabHostWebLocation, getGlabKnownHosts } =
    await import('../../gitlab/projects/gitlab-known-host-probe')
  const { getProjectRefForRemote } =
    await import('../../gitlab/projects/gitlab-project-ref-resolution')
  const knownHosts = await getGlabKnownHosts(undefined, options)
  const project = await getProjectRefForRemote(repoPath, remoteName, knownHosts, undefined, options)
  if (!project) {
    return null
  }
  // SSH remotes name neither the web scheme and port nor the subfolder of the instance; glab does.
  const web = getGlabHostWebLocation(project.host, undefined, options)
  const subfolder = project.subfolder ?? web?.subfolder
  const path = project.path.split('/').map(decodeURIComponentOrOriginal).join('/')
  return {
    host: project.host,
    path: subfolder ? `${subfolder}/${path}` : path,
    provider: 'gitlab',
    webOrigin: /^https?:/i.test(remoteUrl) ? new URL(remoteUrl).origin : web?.origin
  }
}
