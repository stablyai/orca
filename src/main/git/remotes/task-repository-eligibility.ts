import { parseGitRemoteVerboseOutput } from '../../../shared/git/remotes/git-remote-identity'
import { isUnresolvedSshHostAlias } from '../../../shared/git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '../../../shared/git/remotes/public-forge-host'
import { isDefaultGitHubHost } from '../../../shared/github/repositories/repository-identity-key'
import {
  hasPossibleGitHubEnterpriseHost,
  isGitHubHostAuthenticated
} from '../../github/repositories/github-enterprise-repository'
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

/** Undefined means SSH could not rule out a GitHub source. */
async function githubCandidateHost(
  repoPath: string,
  url: string,
  localGitOptions: RemoteRefLocalGitOptions
): Promise<string | null | undefined> {
  // The identity parser expects a user, but OpenSSH can supply it for an SCP-style remote.
  const userlessScp = /^([^@:/\\\s]+):(?!\/\/)(\S+)$/.exec(url)
  const transportUrl =
    userlessScp && !/^[a-z]:[/\\]/i.test(url)
      ? `git@${userlessScp[1]}:${userlessScp[2].replace(/^\/+/, '')}`
      : url
  const identity = parseGitHubRemoteIdentity(transportUrl)
  if (!identity) {
    return null
  }
  const alias = gitHubSshConfigHostAlias(transportUrl)
  if (!alias || getPublicForgeProviderForHost(identity.host) === 'github') {
    return identity.host
  }
  if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(alias)) {
    return undefined
  }
  const { hostname } = await resolveSshConfigHostname(alias, { repoPath, ...localGitOptions })
  return !hostname || isUnresolvedSshHostAlias(hostname) ? undefined : hostname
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
      const enterpriseCandidates = new Set<string>()
      for (const { url } of otherRemotes) {
        const host = await githubCandidateHost(repoPath, url, localGitOptions)
        if (host === undefined) {
          return false
        }
        if (!host) {
          continue
        }
        const owner = getPublicForgeProviderForHost(host)
        if (owner === 'github') {
          return false
        }
        if (!owner) {
          enterpriseCandidates.add(host)
        }
      }
      return !(await hasPossibleGitHubEnterpriseHost(
        enterpriseCandidates,
        repoPath,
        localGitOptions
      ))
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
