import type { GitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../../shared/git/remotes/public-forge-host'
import {
  getGlabHostWebLocation,
  getGlabKnownHosts,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { parseRemoteProjectRefCandidate } from './project-ref-parser'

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
  return webOrigin && webOrigin !== `https://${host}` ? { ...identity, webOrigin } : identity
}
