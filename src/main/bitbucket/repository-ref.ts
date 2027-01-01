import { foldComparableBitbucketHost } from '#shared/git/remotes/git-remote-host-alias'
import { isLocalFilesystemRemote, parseScpRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { localGitRuntimeDistro } from '../git/command-runner/host-routing/local-git-runtime-router'
import {
  createRemoteRefProbeCache,
  type RemoteRefLocalGitOptions
} from '../git/remotes/remote-ref-probe-cache'
import {
  resolveSshConfigHostname,
  type SshConfigResolutionContext
} from '../github/repositories/github-ssh-host-alias-resolution'

export type BitbucketRepoRef = {
  workspace: string
  repoSlug: string
}

type BitbucketRemote = { ref: BitbucketRepoRef; sshHost: string | null }

const repoRefProbeCache = createRemoteRefProbeCache(parseBitbucketRemote)

function parseBitbucketPath(pathname: string): BitbucketRepoRef | null {
  const segments = pathname
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
  // Bitbucket Snippets live under /snippets/<workspace>/<id>/... rather than normal repositories.
  if (segments[0]?.toLowerCase() === 'snippets' && segments.length >= 3) {
    return null
  }
  const [workspace, repoSegment] = segments
  // Bitbucket also serves git at web page URLs, such as /workspace/repo/src/master/.
  const repoSlug = repoSegment?.replace(/\.git$/i, '')
  if (!workspace || !repoSlug) {
    return null
  }
  return {
    workspace: decodeURIComponentOrOriginal(workspace),
    repoSlug: decodeURIComponentOrOriginal(repoSlug)
  }
}

function parseBitbucketRemote(remoteUrl: string): BitbucketRemote | null {
  const trimmed = remoteUrl.trim()
  if (isLocalFilesystemRemote(trimmed)) {
    return null
  }
  const scp = parseScpRemoteUrl(trimmed)
  if (scp) {
    return remoteForHost(scp.host, scp.path, true)
  }
  try {
    const url = new URL(trimmed)
    const ssh = ['ssh:', 'git+ssh:', 'ssh+git:'].includes(url.protocol)
    if (!ssh && !['http:', 'https:', 'git:'].includes(url.protocol)) {
      return null
    }
    return remoteForHost(url.hostname, url.pathname, ssh)
  } catch {
    return null
  }
}

function remoteForHost(host: string, path: string, ssh: boolean): BitbucketRemote | null {
  const direct = foldComparableBitbucketHost(host) === 'bitbucket.org'
  if (!host || (!direct && (!ssh || getPublicForgeProviderForHost(host)))) {
    return null
  }
  const ref = parseBitbucketPath(path)
  return ref && { ref, sshHost: direct ? null : host }
}

export function parseBitbucketRepoRef(remoteUrl: string): BitbucketRepoRef | null {
  const remote = parseBitbucketRemote(remoteUrl)
  return remote && !remote.sshHost ? remote.ref : null
}

async function resolveRemote(
  remote: BitbucketRemote | null,
  context: SshConfigResolutionContext
): Promise<BitbucketRepoRef | null> {
  if (!remote?.sshHost) {
    return remote?.ref ?? null
  }
  const { hostname } = await resolveSshConfigHostname(remote.sshHost, context)
  return hostname && foldComparableBitbucketHost(hostname) === 'bitbucket.org' ? remote.ref : null
}

export function resolveBitbucketRepoRef(
  remoteUrl: string,
  context: SshConfigResolutionContext
): Promise<BitbucketRepoRef | null> {
  return resolveRemote(parseBitbucketRemote(remoteUrl), {
    ...context,
    wslDistro: context.wslDistro ?? localGitRuntimeDistro(context.repoPath)
  })
}

export async function getBitbucketRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<BitbucketRepoRef | null> {
  const wslDistro = localGitOptions.wslDistro ?? localGitRuntimeDistro(repoPath)
  const remote = await repoRefProbeCache.get(repoPath, remoteName, connectionId, {
    ...localGitOptions,
    wslDistro
  })
  return resolveRemote(remote, { repoPath, connectionId, wslDistro })
}

export async function getBitbucketRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<BitbucketRepoRef | null> {
  return getBitbucketRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}
