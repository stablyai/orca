import { isIP } from 'node:net'
import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import {
  rawSshTransportHost,
  userlessScpHost
} from '../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../github/repositories/github-ssh-host-alias-resolution'
import { isUnresolvedSshHostAlias } from '../../shared/git/remotes/git-remote-host-alias'
import {
  hasEmbeddedUrlScheme,
  isLocalFilesystemRemote,
  parseScpRemoteUrl
} from '../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../shared/git/remotes/public-forge-host'
import { decodeURIComponentOrOriginal } from '../../shared/text/lenient-uri-decoding'
import { configuredGiteaApiBaseUrlForHost } from './auth-config'

export type GiteaRepoRef = {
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

const repoRefProbeCache = createRemoteRefProbeCache((remoteUrl) => {
  const ref = parseGiteaRepoRef(remoteUrl)
  // Why raw: `ref.host` is lowercased, and OpenSSH matches Host patterns case-sensitively.
  const sshHost = rawSshTransportHost(remoteUrl) ?? userlessScpHost(remoteUrl)
  return ref && { ref, sshHost: sshHost ?? ref.host }
})

function parsePath(
  pathname: string
): { owner: string; repo: string; basePath: string; rawParts: string[] } | null {
  const withoutSuffix = pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
  const rawParts = withoutSuffix
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
  if (rawParts.length < 2) {
    return null
  }

  const owner = decodeURIComponentOrOriginal(rawParts.at(-2) ?? '')
  const repo = decodeURIComponentOrOriginal(rawParts.at(-1) ?? '')
  if (!owner || !repo) {
    return null
  }

  return {
    owner,
    repo,
    basePath: rawParts.slice(0, -2).join('/'),
    rawParts
  }
}

function apiBaseUrlFromWebBase(webBaseUrl: string): string {
  return `${webBaseUrl.replace(/\/+$/, '')}/api/v1`
}

// Decode each raw segment independently so a malformed escape in one segment cannot mask another.
function decodePathSegments(rawParts: readonly string[]): string[] {
  return rawParts.flatMap((part) =>
    decodeURIComponentOrOriginal(part)
      .split('/')
      .map((segment) => segment.trim())
      .filter(Boolean)
  )
}

// Mirror proxies embed a scheme or forge host inside the path (e.g. /https://github.com/org/repo).
function isMirrorProxyPath(rawParts: readonly string[]): boolean {
  const decodedSegments = decodePathSegments(rawParts)
  const embeddedBaseSegments = decodedSegments.slice(0, -2)
  return (
    decodedSegments.some((segment) => hasEmbeddedUrlScheme(segment)) ||
    embeddedBaseSegments.some((segment) => getPublicForgeProviderForHost(segment) !== null)
  )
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
  if (!parsed || isMirrorProxyPath(parsed.rawParts)) {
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
  const scp = parseScpRemoteUrl(trimmed)
  if (scp) {
    return makeRepoRef(scp.host, scp.path, `https://${scp.host.toLowerCase()}`, false)
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!['http:', 'https:', 'ssh:', 'git+ssh:', 'ssh+git:'].includes(protocol)) {
      return null
    }

    const parsed = parsePath(url.pathname)
    if (!parsed) {
      return null
    }

    const isHttp = protocol === 'http:' || protocol === 'https:'
    const webOrigin = isHttp ? `${protocol}//${url.host}` : `https://${url.hostname.toLowerCase()}`
    return makeRepoRef(url.hostname, url.pathname, webOrigin, isHttp)
  } catch {
    return null
  }
}

/** `git@gitea-work:owner/repo` names a `~/.ssh/config` Host; the server is its HostName. */
async function withSshConfigHostname(
  ref: GiteaRepoRef,
  sshHost: string,
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<GiteaRepoRef | null> {
  // A real server's HostName can be an SSH-only address, such as a LAN IP.
  if (
    getPublicForgeProviderForHost(ref.host) === 'gitea' ||
    (await configuredGiteaApiBaseUrlForHost(ref.apiBaseUrl))
  ) {
    return ref
  }
  const { hostname } = await resolveSshConfigHostname(sshHost, {
    repoPath,
    connectionId,
    wslDistro: localGitOptions.wslDistro
  })
  const resolvedHost = hostname?.toLowerCase()
  if (!resolvedHost || resolvedHost === ref.host) {
    return ref
  }
  const owner = getPublicForgeProviderForHost(resolvedHost)
  if (owner && owner !== 'gitea') {
    return null
  }
  const authority = resolvedHost.includes(':') ? `[${resolvedHost}]` : resolvedHost
  const webBaseUrl = `https://${authority}${ref.webBaseUrl.slice(`https://${ref.host}`.length)}`
  const resolvedRef = {
    ...ref,
    host: resolvedHost,
    apiBaseUrl: apiBaseUrlFromWebBase(webBaseUrl),
    webBaseUrl
  }
  const aliasNamesServer =
    owner === 'gitea' ||
    // An IP may be an SSH-only address for a web name such as `gitea`.
    (isUnresolvedSshHostAlias(ref.host) && isIP(resolvedHost) === 0) ||
    (await configuredGiteaApiBaseUrlForHost(resolvedRef.apiBaseUrl))
  return aliasNamesServer ? resolvedRef : ref
}

export async function getGiteaRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GiteaRepoRef | null> {
  const remote = await repoRefProbeCache.get(repoPath, remoteName, connectionId, localGitOptions)
  if (!remote || remote.ref.explicitHttpRemote) {
    return remote?.ref ?? null
  }
  return withSshConfigHostname(remote.ref, remote.sshHost, repoPath, connectionId, localGitOptions)
}

export async function getGiteaRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GiteaRepoRef | null> {
  return getGiteaRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}
