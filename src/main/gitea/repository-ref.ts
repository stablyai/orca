import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import { isLocalFilesystemRemote } from '../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../shared/git/remotes/public-forge-host'

export type GiteaRepoRef = {
  host: string
  owner: string
  repo: string
  apiBaseUrl: string
  webBaseUrl: string
  // True when the remote URL itself fixed scheme, port, and subpath (HTTP/S remote).
  explicitHttpRemote: boolean
}

export type GiteaLocalGitOptions = {
  wslDistro?: string
}

const repoRefProbeCache = createRemoteRefProbeCache(parseGiteaRepoRef)

/** @internal - exposed for tests only */
export function _resetGiteaRepoRefCache(): void {
  repoRefProbeCache.clear()
}

/** @internal - exposed for tests only */
export function _getGiteaRepoRefCacheSize(): number {
  return repoRefProbeCache.size()
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parsePath(pathname: string): { owner: string; repo: string; basePath: string } | null {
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

  return {
    owner,
    repo,
    basePath: parts.slice(0, -2).join('/')
  }
}

function apiBaseUrlFromWebBase(webBaseUrl: string): string {
  return `${webBaseUrl.replace(/\/+$/, '')}/api/v1`
}

function makeRepoRef(
  host: string,
  path: string,
  webOrigin: string,
  explicitHttpRemote: boolean
): GiteaRepoRef | null {
  const normalizedHost = host.toLowerCase()
  const owner = getPublicForgeProviderForHost(normalizedHost)
  if (!normalizedHost || (owner && owner !== 'gitea')) {
    return null
  }

  const parsed = parsePath(path)
  if (!parsed) {
    return null
  }

  // Self-hosted Gitea/Forgejo SSH paths can include the web/API base subpath.
  const webBaseUrl = parsed.basePath
    ? `${webOrigin.replace(/\/+$/, '')}/${parsed.basePath}`
    : webOrigin
  return {
    host: normalizedHost,
    owner: parsed.owner,
    repo: parsed.repo,
    apiBaseUrl: apiBaseUrlFromWebBase(webBaseUrl),
    webBaseUrl,
    explicitHttpRemote
  }
}

export function parseGiteaRepoRef(remoteUrl: string): GiteaRepoRef | null {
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
      return makeRepoRef(host, path, `https://${host.toLowerCase()}`, false)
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
    const webOrigin = isHttp ? `${protocol}//${url.host}` : `https://${url.hostname.toLowerCase()}`
    return makeRepoRef(isHttp ? url.host : url.hostname, url.pathname, webOrigin, isHttp)
  } catch {
    return null
  }
}

export async function getGiteaRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: GiteaLocalGitOptions = {}
): Promise<GiteaRepoRef | null> {
  return repoRefProbeCache.get(repoPath, remoteName, connectionId, localGitOptions)
}

export async function getGiteaRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: GiteaLocalGitOptions = {}
): Promise<GiteaRepoRef | null> {
  return getGiteaRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}
