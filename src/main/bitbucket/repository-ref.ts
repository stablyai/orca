import { normalizeBitbucketRemoteHost } from '../../shared/git/remotes/git-remote-host-alias'
import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import { decodeURIComponentOrOriginal } from '../../shared/text/lenient-uri-decoding'

export type BitbucketRepoRef = {
  workspace: string
  repoSlug: string
}

type LocalGitExecOptions = {
  wslDistro?: string
}

const repoRefProbeCache = createRemoteRefProbeCache(parseBitbucketRepoRef)

const ALLOWED_BITBUCKET_PROTOCOLS = new Set(['http:', 'https:', 'ssh:', 'git:', 'git+ssh:'])

function parseBitbucketPath(pathname: string): BitbucketRepoRef | null {
  const parts = pathname
    .replace(/\/+$/, '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length < 2) {
    return null
  }
  const workspace = decodeURIComponentOrOriginal(parts[0])
  const repoSlug = decodeURIComponentOrOriginal(parts[1]).replace(/\.git$/i, '')
  if (
    !workspace ||
    !repoSlug ||
    workspace === '.' ||
    workspace === '..' ||
    repoSlug === '.' ||
    repoSlug === '..'
  ) {
    return null
  }
  return { workspace, repoSlug }
}

export function parseBitbucketRepoRef(remoteUrl: string): BitbucketRepoRef | null {
  const trimmed = remoteUrl.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):(\S+)$/)
    if (scpLike && normalizeBitbucketRemoteHost(scpLike[1]) === 'bitbucket.org') {
      return parseBitbucketPath(scpLike[2])
    }
  }

  try {
    const url = new URL(trimmed)
    if (
      !ALLOWED_BITBUCKET_PROTOCOLS.has(url.protocol.toLowerCase()) ||
      normalizeBitbucketRemoteHost(url.hostname) !== 'bitbucket.org'
    ) {
      return null
    }
    return parseBitbucketPath(url.pathname)
  } catch {
    return null
  }
}

export async function getBitbucketRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<BitbucketRepoRef | null> {
  return repoRefProbeCache.get(repoPath, remoteName, connectionId, localGitOptions)
}

export async function getBitbucketRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<BitbucketRepoRef | null> {
  return getBitbucketRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}
