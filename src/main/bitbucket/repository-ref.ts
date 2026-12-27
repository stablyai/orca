import {
  foldWwwHostAlias,
  normalizeBitbucketRemoteHost
} from '../../shared/git/remotes/git-remote-host-alias'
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

function parseBitbucketPath(pathname: string): BitbucketRepoRef | null {
  const [workspace, repoSegment] = pathname
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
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

export function parseBitbucketRepoRef(remoteUrl: string): BitbucketRepoRef | null {
  const trimmed = remoteUrl.trim()
  const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):(\S+)$/)
  if (scpLike && foldWwwHostAlias(normalizeBitbucketRemoteHost(scpLike[1])) === 'bitbucket.org') {
    return parseBitbucketPath(scpLike[2])
  }

  try {
    const url = new URL(trimmed)
    if (foldWwwHostAlias(normalizeBitbucketRemoteHost(url.hostname)) !== 'bitbucket.org') {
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
