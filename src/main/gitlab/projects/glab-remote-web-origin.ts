import type { GitRemoteIdentity } from '#shared/git/remotes/git-remote-identity'
import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import {
  getGlabHostWebLocation,
  getGlabKnownHosts,
  glabRunKey,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { getStoredGlabLoginLocation } from './ssh-aliased-glab-hosts'
import {
  parseRemoteProjectRefCandidate,
  stripGitLabSubfolder,
  type ProjectRef
} from './project-ref-parser'

/** Adds the web origin glab reports for a self-hosted SSH remote; HTTP remotes already name theirs. */
export async function withGlabWebOrigin(
  identity: GitRemoteIdentity,
  previous: GitRemoteIdentity | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<GitRemoteIdentity> {
  const host = /^https?:/i.test(identity.remoteUrl)
    ? undefined
    : parseRemoteProjectRefCandidate(identity.remoteUrl)?.host
  if (!host || getPublicForgeProviderForHost(host)) {
    return identity
  }
  await getGlabKnownHosts(undefined, localGitOptions)
  const webOrigin =
    getGlabHostWebLocation(host, undefined, localGitOptions)?.origin ??
    // A failed glab probe must not discard the last answer.
    (previous?.canonicalKey === identity.canonicalKey ? previous.webOrigin : undefined)
  // Keep even the default origin for a dotless host: without it, readers take the host for an SSH alias.
  return webOrigin && (webOrigin !== `https://${host}` || isUnresolvedSshHostAlias(host))
    ? { ...identity, webOrigin }
    : identity
}

/** HTTP clone URLs include the instance's relative URL root; the API project path starts after it. */
export function resolveGitLabRemoteProjectPath(
  project: ProjectRef,
  remoteUrl: string,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ProjectRef {
  // SSH paths already start at the namespace.
  if (!/^https?:\/\//i.test(remoteUrl.trim())) {
    return project
  }
  const location =
    getGlabHostWebLocation(project.host, connectionId, localGitOptions) ??
    getStoredGlabLoginLocation(project.host, glabRunKey(repoPath, connectionId, localGitOptions))
  const subfolder = location?.subfolder
  return subfolder ? stripGitLabSubfolder(project, subfolder) : project
}
