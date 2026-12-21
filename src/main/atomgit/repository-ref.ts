import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import { isLocalFilesystemRemote } from '../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../shared/git/remotes/public-forge-host'

export type AtomGitRepoRef = {
  host: string
  owner: string
  repo: string
  apiBaseUrl: string
  webBaseUrl: string
  // True when the remote URL itself fixed scheme, port, and subpath (HTTP/S remote).
  explicitHttpRemote: boolean
}

type LocalGitExecOptions = {
  wslDistro?: string
}

const repoRefProbeCache = createRemoteRefProbeCache(parseAtomGitRepoRef)

/** @internal - exposed for tests only */
export function _resetAtomGitRepoRefCache(): void {
  repoRefProbeCache.clear()
}

/** @internal - exposed for tests only */
export function _getAtomGitRepoRefCacheSize(): number {
  return repoRefProbeCache.size()
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parsePath(pathname: string): { owner: string; repo: string } | null {
  const withoutSuffix = pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
  const parts = withoutSuffix
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length < 2) {
    return null
  }

  const owner = decodeSegment(parts.at(-2) ?? '')
  const repo = decodeSegment(parts.at(-1) ?? '')
  if (!owner || !repo) {
    return null
  }

  return { owner, repo }
}

function makeRepoRef(
  host: string,
  path: string,
  webOrigin: string,
  explicitHttpRemote: boolean
): AtomGitRepoRef | null {
  const normalizedHost = host.toLowerCase()
  // Only the recognized AtomGit host belongs to this adapter; unknown hosts (self-hosted
  // Gitee-style servers included) stay with their own adapters or plain git.
  if (getPublicForgeProviderForHost(normalizedHost) !== 'atomgit') {
    return null
  }

  const parsed = parsePath(path)
  if (!parsed) {
    return null
  }

  const webBaseUrl = webOrigin.replace(/\/+$/, '')
  return {
    host: normalizedHost,
    owner: parsed.owner,
    repo: parsed.repo,
    apiBaseUrl: `${webBaseUrl}/api/v5`,
    webBaseUrl,
    explicitHttpRemote
  }
}

export function parseAtomGitRepoRef(remoteUrl: string): AtomGitRepoRef | null {
  const trimmed = remoteUrl.trim()
  // Git reads `C:/...` as a local Windows path, never as scp-like `host:path`.
  if (isLocalFilesystemRemote(trimmed)) {
    return null
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+?)(?:\.git)?$/)
    if (scpLike) {
      const host = scpLike[1]
      const path = scpLike[2]
      return makeRepoRef(host, path, 'https://atomgit.com', false)
    }
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!['http:', 'https:', 'ssh:', 'git+ssh:'].includes(protocol)) {
      return null
    }

    const parsed = parsePath(url.pathname)
    if (!parsed) {
      return null
    }

    const isHttp = protocol === 'http:' || protocol === 'https:'
    const webOrigin = isHttp ? `${protocol}//${url.host}` : 'https://atomgit.com'
    return makeRepoRef(url.hostname, url.pathname, webOrigin, isHttp)
  } catch {
    return null
  }
}

export async function getAtomGitRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<AtomGitRepoRef | null> {
  return repoRefProbeCache.get(repoPath, remoteName, connectionId, localGitOptions)
}

export async function getAtomGitRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<AtomGitRepoRef | null> {
  return getAtomGitRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}
