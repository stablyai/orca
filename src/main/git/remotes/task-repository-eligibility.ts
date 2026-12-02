import { parseGitRemoteVerboseOutput } from '../../../shared/git/remotes/git-remote-identity'
import { isUnresolvedSshHostAlias } from '../../../shared/git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '../../../shared/git/remotes/public-forge-host'
import { isDefaultGitHubHost } from '../../../shared/github/repositories/repository-identity-key'
import { getGitHubApiRepositoryForRemoteUrl } from '../../github/repositories/github-api-repository-remote-probe'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import {
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity
} from '../../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'
import {
  getGlabKnownHosts,
  getGlabPartialHosts
} from '../../gitlab/projects/gitlab-known-host-probe'
import { parseGitLabProjectRef } from '../../gitlab/projects/project-ref-parser'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'
import type { RemoteRefLocalGitOptions } from './remote-ref-probe-cache'

async function couldBeGitHubRemote(
  repoPath: string,
  url: string,
  localGitOptions: RemoteRefLocalGitOptions
): Promise<boolean> {
  const identity = parseGitHubRemoteIdentity(url)
  if (!identity) {
    return false
  }
  if (getPublicForgeProviderForHost(identity.host) === 'github') {
    return true
  }
  const alias = gitHubSshConfigHostAlias(url)
  if (alias) {
    const { hostname } = await resolveSshConfigHostname(alias, { repoPath, ...localGitOptions })
    if (!hostname || isUnresolvedSshHostAlias(hostname)) {
      return true
    }
    if (getPublicForgeProviderForHost(hostname) === 'github') {
      return true
    }
  }
  return Boolean(await getGitHubApiRepositoryForRemoteUrl(repoPath, url, null, localGitOptions))
}

/** Call only after the requested provider found no usable source; unknown is never exclusion evidence. */
export async function isTaskRepositoryIneligible(
  repoPath: string,
  provider: 'github' | 'gitlab',
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<boolean> {
  if (connectionId) {
    return false
  }
  try {
    // Read the complete current set: a cached primary remote cannot rule out a matching upstream or extra remote.
    const { stdout } = await withRepositoryGitCause(
      repoPath,
      localGitOptions,
      { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
      () =>
        gitExecFileAsync(['remote', '-v'], {
          cwd: repoPath,
          timeout: REMOTE_URL_PROBE_TIMEOUT_MS,
          ...localGitOptions
        })
    )
    const remotes = parseGitRemoteVerboseOutput(stdout)
    if (remotes.length === 0) {
      return false
    }
    if (provider === 'github') {
      // Partial glab auth still proves the hosts that did log in.
      const gitLabHosts = [
        ...(await getGlabKnownHosts(connectionId, localGitOptions)),
        ...getGlabPartialHosts(connectionId, localGitOptions)
      ]
      const otherRemotes = remotes.filter(({ url }) => !parseGitLabProjectRef(url, gitLabHosts))
      if (otherRemotes.length === remotes.length) {
        return false
      }
      for (const { url } of otherRemotes) {
        if (await couldBeGitHubRemote(repoPath, url, localGitOptions)) {
          return false
        }
      }
      return true
    }
    for (const { url } of remotes) {
      const identity = parseGitHubRemoteIdentity(url)
      if (
        !identity ||
        (!isDefaultGitHubHost(identity.host) &&
          !(await isGitHubHostAuthenticated(identity.host, repoPath, null, localGitOptions)))
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
