import {
  foldWwwHostAlias,
  normalizeForgeWebHost
} from '../../../shared/git/remotes/git-remote-host-alias'
import { parseScpRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../../shared/git/remotes/public-forge-host'
import type { RemoteRepoWebLink } from '../../../shared/git/remotes/remote-repo-web-link'
import { decodeURIComponentOrOriginal } from '../../../shared/text/lenient-uri-decoding'

// Scoped local fork of the hosted-git-info@9.0.3 behavior Orca used.
// Keep only the provider parsing and file/commit URL construction needed by source links.
type HostedRemoteProvider = 'github' | 'gitlab' | 'bitbucket' | 'gitea' | 'azure-devops'

export type HostedRemote = {
  host: string
  path: string
  provider: HostedRemoteProvider
  /** Set when the web UI is not at `https://<host>`. */
  webOrigin?: string
}

type HostedRemoteHost = {
  host: string
  provider: HostedRemoteProvider
}

const shorthandHosts: Record<string, { host: string; provider: HostedRemoteProvider }> = {
  bitbucket: { host: 'bitbucket.org', provider: 'bitbucket' },
  github: { host: 'github.com', provider: 'github' },
  gitlab: { host: 'gitlab.com', provider: 'gitlab' }
}

function providerForHost(host: string): HostedRemoteHost | null {
  const normalized = foldWwwHostAlias(normalizeForgeWebHost(host))
  const provider = getPublicForgeProviderForHost(normalized)
  if (
    (normalized === 'github.com' ||
      normalized === 'gitlab.com' ||
      normalized === 'bitbucket.org' ||
      normalized === 'codeberg.org') &&
    provider &&
    provider !== 'azure-devops'
  ) {
    return { host: normalized, provider }
  }
  return null
}

function trimGitSuffix(path: string): string {
  return path.replace(/\.git$/i, '')
}

function cleanRemotePath(path: string): string | null {
  const normalized = trimGitSuffix(path.replace(/^\/+/, '').replace(/\/+$/, ''))
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length < 2) {
    return null
  }
  return parts.map(decodeURIComponentOrOriginal).join('/')
}

/** `sshHostname` is the real host when the URL names it by an alias from `~/.ssh/config`. */
export function parseHostedRemote(remoteUrl: string, sshHostname?: string): HostedRemote | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/, '')
  const shorthand = trimmed.match(/^([a-z]+):([^/].+)$/i)
  if (shorthand && !sshHostname) {
    const host = shorthandHosts[shorthand[1].toLowerCase()]
    const path = cleanRemotePath(shorthand[2])
    return host && path ? { ...host, path } : null
  }

  const scp = parseScpRemoteUrl(trimmed)
  if (scp) {
    const hosted = providerForHost(sshHostname ?? scp.host)
    const path = cleanRemotePath(scp.path)
    return hosted && path ? { host: hosted.host, path, provider: hosted.provider } : null
  }

  try {
    const url = new URL(trimmed)
    if (!['git:', 'http:', 'https:', 'ssh:', 'ssh+git:'].includes(url.protocol.toLowerCase())) {
      return null
    }
    const hosted = providerForHost(sshHostname ?? url.hostname)
    const path = cleanRemotePath(url.pathname)
    return hosted && path ? { host: hosted.host, path, provider: hosted.provider } : null
  } catch {
    return null
  }
}

function encodeRemotePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function hostedRemoteWebUrl(remote: HostedRemote): string {
  return `${remote.webOrigin ?? `https://${remote.host}`}/${encodeRemotePath(remote.path)}`
}

export function buildHostedRemoteRepoLink(remote: HostedRemote | null): RemoteRepoWebLink | null {
  return remote ? { url: hostedRemoteWebUrl(remote), provider: remote.provider } : null
}

function encodeRelativePath(path: string): string {
  return path.split('/').filter(Boolean).map(encodeURIComponent).join('/')
}

function encodeBitbucketFileLineFragment(path: string, line: number, endLine?: number): string {
  const fileName = path.split('/').findLast(Boolean)
  const rangeSuffix = endLine === undefined ? '' : `:${endLine}`
  return fileName ? `#${encodeURIComponent(`${fileName}-${line}`)}${rangeSuffix}` : ''
}

// The formats GitHub renders: https://github.com/github/markup#markups
const GITHUB_RENDERED_DOCUMENT =
  /\.(?:md|markdown|mdown|mkdn|mkd|mdwn|mdx|livemd|ronn|rst|adoc|asciidoc|asc|org|textile|rdoc|pod|creole|mediawiki|wiki)$/i

export function buildHostedRemoteFileUrl(
  remote: HostedRemote | null,
  relativePath: string,
  branch: string,
  line: number,
  endLine?: number,
  atBranch?: string
): string | null {
  if (!remote) {
    return null
  }

  const encodedBranch = encodeURIComponent(branch)
  const encodedFilePath = encodeRelativePath(relativePath)
  const filePathSuffix = encodedFilePath ? `/${encodedFilePath}` : ''
  const baseUrl = hostedRemoteWebUrl(remote)
  const rangeEnd = endLine !== undefined && endLine > line ? endLine : undefined

  if (remote.provider === 'github') {
    const rangeSuffix = rangeEnd === undefined ? '' : `-L${rangeEnd}`
    // GitHub ignores a line anchor on a rendered document unless the plain source view is asked for.
    const plainQuery = GITHUB_RENDERED_DOCUMENT.test(relativePath) ? '?plain=1' : ''
    return `${baseUrl}/blob/${encodedBranch}${filePathSuffix}${plainQuery}#L${line}${rangeSuffix}`
  }
  if (remote.provider === 'gitlab') {
    const rangeSuffix = rangeEnd === undefined ? '' : `-${rangeEnd}`
    return `${baseUrl}/-/blob/${encodedBranch}${filePathSuffix}#L${line}${rangeSuffix}`
  }
  const isCommit = /^[\da-f]{40}(?:[\da-f]{24})?$/.test(branch)
  if (remote.provider === 'azure-devops') {
    // Azure has no HEAD version; without one it opens the default branch.
    const version = branch === 'HEAD' ? '' : `&version=${isCommit ? 'GC' : 'GB'}${encodedBranch}`
    // Azure marks a selection that ends before the first column of the line after it.
    return `${baseUrl}?path=/${encodedFilePath}${version}&line=${line}&lineEnd=${(rangeEnd ?? line) + 1}&lineStartColumn=1&lineEndColumn=1&_a=contents`
  }
  if (remote.provider === 'gitea') {
    const rangeSuffix = rangeEnd === undefined ? '' : `-L${rangeEnd}`
    const refKind = isCommit ? 'commit' : 'branch'
    // As on GitHub, a rendered document has no lines to jump to.
    const sourceQuery = GITHUB_RENDERED_DOCUMENT.test(relativePath) ? '?display=source' : ''
    return `${baseUrl}/src/${refKind}/${encodeRemotePath(branch)}${filePathSuffix}${sourceQuery}#L${line}${rangeSuffix}`
  }
  const atQuery = atBranch ? `?at=${encodeURIComponent(atBranch)}` : ''
  return `${baseUrl}/src/${encodedBranch}${filePathSuffix}${atQuery}${encodeBitbucketFileLineFragment(relativePath, line, rangeEnd)}`
}

export function buildHostedRemoteCommitUrl(
  remote: HostedRemote | null,
  sha: string
): string | null {
  const normalizedSha = sha.trim()
  if (!normalizedSha || !remote) {
    return null
  }

  const baseUrl = hostedRemoteWebUrl(remote)
  const encodedSha = encodeURIComponent(normalizedSha)

  if (remote.provider === 'gitlab') {
    return `${baseUrl}/-/commit/${encodedSha}`
  }
  if (remote.provider === 'bitbucket') {
    return `${baseUrl}/commits/${encodedSha}`
  }
  return `${baseUrl}/commit/${encodedSha}`
}
