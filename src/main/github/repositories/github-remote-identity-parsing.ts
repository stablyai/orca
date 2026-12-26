import { normalizeGitHubRemoteHost } from '../../../shared/git/remotes/git-remote-host-alias'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'

export type GitHubRemoteIdentity = GitHubOwnerRepo & { host: string }

function normalizeGitHubWebHost(host: string): string {
  const normalized = normalizeGitHubRemoteHost(host)
  return normalized === 'www.github.com' ? 'github.com' : normalized
}

/** GitHub SSH certificate users can be org-<id>, not just git. */
const SCP_REMOTE_PATTERN = /^[^@\s/:]+@([^:\s/]+):(\S+)$/

// HTTP ports identify API endpoints; SSH, git, and teleport ports are transport-only.
function hostFromRemoteUrl(url: URL): string {
  const protocol = url.protocol.toLowerCase()
  return protocol === 'http:' || protocol === 'https:' ? url.host : url.hostname
}

function parseGitHubRemotePath(path: string): Pick<GitHubRemoteIdentity, 'owner' | 'repo'> | null {
  const parts = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/')
  if (parts.length !== 2) {
    return null
  }
  const [owner, repoWithSuffix] = parts
  const repo = repoWithSuffix.replace(/\.git$/i, '')
  if (!owner || !repo) {
    return null
  }
  return { owner, repo }
}

/** SCP-style / ssh:// / git+ssh:// remotes may use an OpenSSH Host alias. */
export function remoteUrlUsesSshTransport(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim().toLowerCase()
  return (
    isScpStyleRemote(trimmed) || trimmed.startsWith('ssh://') || trimmed.startsWith('git+ssh://')
  )
}

function isScpStyleRemote(remoteUrl: string): boolean {
  return SCP_REMOTE_PATTERN.test(remoteUrl) || userlessGitHubScpRemote(remoteUrl) !== null
}

/** Git's scp form allows no user (`github.com:owner/repo`). Only github.com is read that way: another
 *  user-less host may be an ssh alias or another forge, and `transport::address` is a remote helper. */
function userlessGitHubScpRemote(remoteUrl: string): { host: string; path: string } | null {
  const match = remoteUrl.match(/^([^@:\s/\\]+):(?!:)(\S+)$/)
  return match && normalizeGitHubRemoteHost(match[1]) === 'github.com'
    ? { host: match[1], path: match[2] }
    : null
}

/** git also reads a user-less `host:owner/repo` (e.g. `github:owner/repo`) as SSH to a Host alias. */
export function userlessScpHost(remoteUrl: string): string | null {
  return /^([^@\s/:]+):(?!\/\/)\S+$/.exec(remoteUrl.trim())?.[1] ?? null
}

/** SSH transport host as written, preserving SCP alias case. */
export function rawSshTransportHost(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  const scpHost =
    trimmed.match(/^[^@\s/:]+@([^:]+):/i)?.[1] ?? userlessGitHubScpRemote(trimmed)?.host
  if (scpHost) {
    return scpHost
  }
  try {
    const url = new URL(trimmed)
    if (!['ssh:', 'git+ssh:'].includes(url.protocol.toLowerCase())) {
      return null
    }
    return url.hostname || null
  } catch {
    return null
  }
}

/** Non-GitHub SSH host that may need OpenSSH alias expansion. */
export function gitHubSshConfigHostAlias(remoteUrl: string): string | null {
  if (!remoteUrlUsesSshTransport(remoteUrl)) {
    return null
  }
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  if (!identity || identity.host === 'github.com') {
    return null
  }
  return rawSshTransportHost(remoteUrl) ?? identity.host
}

export function parseGitHubRemoteIdentity(remoteUrl: string): GitHubRemoteIdentity | null {
  const trimmed = remoteUrl.trim()
  const sshMatch = SCP_REMOTE_PATTERN.exec(trimmed)
  if (sshMatch) {
    const path = parseGitHubRemotePath(sshMatch[2])
    return path ? { host: normalizeGitHubRemoteHost(sshMatch[1]), ...path } : null
  }
  const userless = userlessGitHubScpRemote(trimmed)
  const userlessPath = userless && parseGitHubRemotePath(userless.path)
  if (userlessPath) {
    return { host: 'github.com', ...userlessPath }
  }

  try {
    const url = new URL(trimmed)
    if (
      !['git:', 'git+ssh:', 'http:', 'https:', 'ssh:', 'teleport:'].includes(
        url.protocol.toLowerCase()
      )
    ) {
      return null
    }
    const path = parseGitHubRemotePath(url.pathname)
    if (!path) {
      return null
    }
    const protocol = url.protocol.toLowerCase()
    const parsedHost = hostFromRemoteUrl(url)
    const host =
      protocol === 'http:' || protocol === 'https:'
        ? normalizeGitHubWebHost(parsedHost)
        : normalizeGitHubRemoteHost(parsedHost)
    return { host, ...path }
  } catch {
    return null
  }
}

export function parseGitHubOwnerRepo(remoteUrl: string): GitHubOwnerRepo | null {
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  if (!identity || identity.host.toLowerCase() !== 'github.com') {
    return null
  }
  return { owner: identity.owner, repo: identity.repo }
}

/** Parse github.com identity using an expanded SSH HostName. */
export function parseGitHubOwnerRepoWithResolvedSshHostname(
  remoteUrl: string,
  resolvedSshHostname: string | null | undefined
): GitHubOwnerRepo | null {
  const direct = parseGitHubOwnerRepo(remoteUrl)
  if (direct) {
    return direct
  }
  if (!remoteUrlUsesSshTransport(remoteUrl)) {
    return null
  }
  if (!resolvedSshHostname?.trim()) {
    return null
  }
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  if (!identity) {
    return null
  }
  if (normalizeGitHubWebHost(resolvedSshHostname.trim()) !== 'github.com') {
    return null
  }
  return { owner: identity.owner, repo: identity.repo }
}

/** Effective forge host after optional SSH config HostName expansion. */
export function effectiveGitHubRemoteHost(
  parsedHost: string,
  resolvedSshHostname?: string | null
): string {
  const candidate = resolvedSshHostname?.trim() || parsedHost
  return normalizeGitHubWebHost(candidate)
}
