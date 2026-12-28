import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import { normalizeGitLabRemoteHost } from '#shared/git/remotes/git-remote-host-alias'
import { isLocalFilesystemRemote } from '#shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

export type ProjectRef = GitLabProjectRef

/** `settled` is false only while the API hosts mapped to an SSH host, or the SSH config of an alias known to be GitLab, cannot be read. */
export type ProjectRefResolution = { project: ProjectRef | null; settled: boolean }

/** Moves an instance's relative URL root out of a web path; refs without the mount are unchanged. */
export function stripGitLabSubfolder(ref: ProjectRef, subfolder: string): ProjectRef {
  const prefix = `${subfolder}/`
  const path = ref.path.startsWith(prefix) ? ref.path.slice(prefix.length) : ''
  return path ? { ...ref, path, subfolder } : ref
}

/** Authenticated custom hosts extend the built-in GitLab host inventory at runtime. */
export const DEFAULT_GITLAB_HOSTS = ['gitlab.com'] as const

export function normalizeGitLabHost(value: string): string {
  return value.trim().toLowerCase()
}

function hostnameOf(host: string): string {
  return host.replace(/:\d+$/, '')
}

function stripGitSuffix(path: string): string {
  return path.replace(/\/+$/, '').replace(/\.git$/i, '')
}

function isMirrorProxyProjectPath(path: string): boolean {
  const parts = stripGitSuffix(path).replace(/^\/+/, '').split('/').filter(Boolean)
  const basePath = parts.slice(0, -2).join('/')
  return decodeURIComponentOrOriginal(basePath)
    .toLowerCase()
    .split('/')
    .some(
      (segment) =>
        /^(?:https?|ssh|git):$/.test(segment) || getPublicForgeProviderForHost(segment) !== null
    )
}

// HTTP ports identify API endpoints; SSH/git ports are transport-only.
function hostIdentityFromUrl(url: URL): string {
  const protocol = url.protocol.toLowerCase()
  if (protocol === 'http:' || protocol === 'https:') {
    return url.host
  }
  return url.hostname
}

function makeProjectRefForTrustedHost(host: string, path: string): ProjectRef | null {
  const normalizedHost = normalizeGitLabRemoteHost(host)
  const normalizedPath = stripGitSuffix(path.replace(/^\/+/, '')).trim()
  if (!normalizedPath.includes('/') || isMirrorProxyProjectPath(normalizedPath)) {
    return null
  }
  return { host: normalizedHost, path: normalizedPath }
}

/** Match ports exactly unless the known-host entry is legacy/portless, which matches any port on that hostname. */
function knownHostMatches(urlHost: string, knownHost: string): boolean {
  if (urlHost === knownHost) {
    return true
  }
  if (hostnameOf(knownHost) === knownHost) {
    return hostnameOf(urlHost) === knownHost
  }
  return false
}

/** `sshHostname` is the real host when the URL names it by an alias from `~/.ssh/config`. */
export function parseRemoteProjectRefCandidate(
  remoteUrl: string,
  sshHostname?: string
): ProjectRef | null {
  const trimmed = remoteUrl.trim()
  // Git reads `C:/...` as a local Windows path, never as scp-like `host:path`.
  if (isLocalFilesystemRemote(trimmed)) {
    return null
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+?)(?:\.git)?$/)
    if (scpLike) {
      return makeProjectRefForTrustedHost(sshHostname ?? scpLike[1], scpLike[2])
    }
  }

  try {
    const url = new URL(trimmed)
    if (!['http:', 'https:', 'ssh:', 'git:', 'git+ssh:'].includes(url.protocol.toLowerCase())) {
      return null
    }
    return makeProjectRefForTrustedHost(sshHostname ?? hostIdentityFromUrl(url), url.pathname)
  } catch {
    return null
  }
}

export function parseGitLabProjectRefCandidate(
  remoteUrl: string,
  sshHostname?: string
): ProjectRef | null {
  const candidate = parseRemoteProjectRefCandidate(remoteUrl, sshHostname)
  if (!candidate) {
    return null
  }
  const owner = getPublicForgeProviderForHost(candidate.host)
  return owner && owner !== 'gitlab' ? null : candidate
}

export function parseGitLabProjectRef(
  remoteUrl: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  sshHostname?: string
): ProjectRef | null {
  const candidate = parseGitLabProjectRefCandidate(remoteUrl, sshHostname)
  if (!candidate) {
    return null
  }
  return knownHosts.some((host) => knownHostMatches(candidate.host, normalizeGitLabHost(host)))
    ? candidate
    : null
}
