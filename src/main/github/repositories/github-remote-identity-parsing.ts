import {
  foldGitHubWwwRemoteHost,
  normalizeGitHubRemoteHost
} from '#shared/git/remotes/git-remote-host-alias'
import { parseScpRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'

export type GitHubRemoteIdentity = GitHubOwnerRepo & { host: string }

/** GitHub SSH certificate users can be org-<id>, not just git. */
function parseUserScpRemote(remoteUrl: string): { host: string; path: string } | null {
  const scp = parseScpRemoteUrl(remoteUrl)
  return scp && scp.user !== null ? { host: scp.host, path: scp.path } : null
}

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

/** SCP-style / ssh:// / git+ssh:// / ssh+git:// remotes may use an OpenSSH Host alias. */
export function remoteUrlUsesSshTransport(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim().toLowerCase()
  return (
    isScpStyleRemote(trimmed) ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git+ssh://') ||
    trimmed.startsWith('ssh+git://')
  )
}

function isScpStyleRemote(remoteUrl: string): boolean {
  return parseUserScpRemote(remoteUrl) !== null || userlessGitHubScpRemote(remoteUrl) !== null
}

/** Git's scp form allows no user (`github.com:owner/repo`). Only github.com is read that way: another
 *  user-less host may be an ssh alias or another forge, and `transport::address` is a remote helper. */
function userlessGitHubScpRemote(remoteUrl: string): { host: string; path: string } | null {
  const scp = parseScpRemoteUrl(remoteUrl)
  return scp && scp.user === null && normalizeGitHubRemoteHost(scp.host) === 'github.com'
    ? { host: scp.host, path: scp.path }
    : null
}

/** git also reads a user-less `host:owner/repo` (e.g. `github:owner/repo`) as SSH to a Host alias. */
export function userlessScpHost(remoteUrl: string): string | null {
  const scp = parseScpRemoteUrl(remoteUrl)
  return scp && scp.user === null ? scp.host : null
}

/** SSH transport host as written, preserving SCP alias case. */
export function rawSshTransportHost(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  const scp = parseScpRemoteUrl(trimmed, { allowSpacesInPath: true })
  const scpHost = scp?.user ? scp.host : userlessGitHubScpRemote(trimmed)?.host
  if (scpHost) {
    return scpHost
  }
  try {
    const url = new URL(trimmed)
    if (!['ssh:', 'git+ssh:', 'ssh+git:'].includes(url.protocol.toLowerCase())) {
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

/** A candidate only: the caller must resolve SSH aliases and verify the Enterprise host. */
export function parseGitHubRemoteCandidate(
  remoteUrl: string
): (GitHubRemoteIdentity & { sshAlias: string | null }) | null {
  const scp = parseScpRemoteUrl(remoteUrl)
  if (scp && scp.user === null && foldGitHubWwwRemoteHost(scp.host) !== 'github.com') {
    const path = parseGitHubRemotePath(scp.path)
    return path ? { ...path, host: foldGitHubWwwRemoteHost(scp.host), sshAlias: scp.host } : null
  }
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  return identity ? { ...identity, sshAlias: gitHubSshConfigHostAlias(remoteUrl) } : null
}

export function parseGitHubRemoteIdentity(remoteUrl: string): GitHubRemoteIdentity | null {
  const trimmed = remoteUrl.trim()
  const sshMatch = parseUserScpRemote(trimmed)
  if (sshMatch) {
    const path = parseGitHubRemotePath(sshMatch.path)
    return path ? { host: foldGitHubWwwRemoteHost(sshMatch.host), ...path } : null
  }
  const userless = userlessGitHubScpRemote(trimmed)
  const userlessPath = userless && parseGitHubRemotePath(userless.path)
  if (userlessPath) {
    return { host: 'github.com', ...userlessPath }
  }

  try {
    const url = new URL(trimmed)
    if (
      !['git:', 'git+ssh:', 'http:', 'https:', 'ssh:', 'ssh+git:', 'teleport:'].includes(
        url.protocol.toLowerCase()
      )
    ) {
      return null
    }
    const path = parseGitHubRemotePath(url.pathname)
    return path ? { host: foldGitHubWwwRemoteHost(hostFromRemoteUrl(url)), ...path } : null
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
  if (normalizeGitHubRemoteHost(resolvedSshHostname.trim()) !== 'github.com') {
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
  return normalizeGitHubRemoteHost(candidate)
}
