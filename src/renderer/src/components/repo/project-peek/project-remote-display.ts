import type { Repo } from '#shared/repository/repo-types'
import { buildGitHubRepoUrl } from '#shared/github/repositories/links'
import { isDefaultGitHubHost } from '#shared/github/repositories/repository-identity-key'
import { normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { getGitRemoteProviderIdentity } from '#shared/project/host-setup/project-host-setup-projection'
import { parseRemoteRepo } from '../../right-sidebar/source-control/review/remote-repo'

export type ProjectRemoteDisplay = {
  provider: 'github' | 'gitlab' | 'other'
  /** `owner/repo` for hosted remotes, else the normalized remote path. */
  slug: string
  /** Set for GitHub remotes, where the avatar can be offered as the project icon. */
  owner: string | null
  name: string | null
  /** Only off the provider's main host (GHES, self-hosted GitLab); shown on hover, never in place of the slug. */
  host: string | null
  webUrl: string | null
}

/** True for a known non-github.com GitHub host, excluding unresolved SSH aliases. */
export function isKnownNonPublicGitHubHost(remote: ProjectRemoteDisplay | null): boolean {
  return (
    remote?.provider === 'github' &&
    remote.host !== null &&
    remote.webUrl !== null &&
    !remote.host.toLowerCase().startsWith('github.com')
  )
}

type RemoteRepo = Pick<Repo, 'gitRemoteIdentity' | 'upstream' | 'repoIcon'>

// Repos registered before remote identities were recorded still carry the slug on their GitHub avatar.
function githubIdentityFromAvatar(
  repo: RemoteRepo
): { owner: string; repo: string; host?: string } | null {
  if (repo.repoIcon?.type !== 'image' || repo.repoIcon.source !== 'github') {
    return null
  }
  const [owner, name, ...rest] = (repo.repoIcon.label ?? '').split('/')
  if (!owner || !name || rest.length > 0) {
    return null
  }
  let host: string | undefined
  try {
    const url = new URL(repo.repoIcon.src)
    host = url.protocol === 'https:' ? url.host : undefined
  } catch {
    // Legacy persisted icons can be malformed; keep the host-less fallback.
  }
  return {
    owner,
    repo: name,
    ...(host && !isDefaultGitHubHost(host) ? { host } : {})
  }
}

// A dotless SSH host can be just a Host alias from ~/.ssh/config, which is not a website. Without
// a known web origin there is nothing to link, as in Project Settings.
function isSshAliasWithoutWebOrigin(repo: RemoteRepo, host: string): boolean {
  const { remoteUrl, webOrigin } = repo.gitRemoteIdentity ?? {}
  if (!remoteUrl || webOrigin || /^https?:\/\//i.test(remoteUrl.trim())) {
    return false
  }
  return isUnresolvedSshHostAlias(host)
}

/** The checkout's own remote; a fork's parent is reported separately by the fork indicator. */
export function getProjectRemoteDisplay(repo: RemoteRepo): ProjectRemoteDisplay | null {
  const github = getGitRemoteProviderIdentity(repo) ?? githubIdentityFromAvatar(repo)
  if (github) {
    const host = github.host && github.host !== 'github.com' ? github.host : null
    return {
      provider: 'github',
      slug: `${github.owner}/${github.repo}`,
      owner: github.owner,
      name: github.repo,
      host,
      webUrl: host && isSshAliasWithoutWebOrigin(repo, host) ? null : buildGitHubRepoUrl(github)
    }
  }
  const remoteUrl = repo.gitRemoteIdentity?.remoteUrl
  const normalized = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
  if (!remoteUrl || !normalized) {
    return null
  }
  const slash = normalized.indexOf('/')
  const host = slash > 0 ? normalized.slice(0, slash) : normalized
  const slug = slash > 0 ? normalized.slice(slash + 1) : normalized
  const webBaseUrl = parseRemoteRepo(remoteUrl)?.webBaseUrl ?? `https://${normalized}`
  const webOrigin = repo.gitRemoteIdentity?.webOrigin
  const isGitLab = host === 'gitlab.com' || host.startsWith('gitlab.')
  // The identity key drops the scheme and port that self-hosted http(s) forges need.
  const resolvedWebUrl = webOrigin
    ? webBaseUrl.replace(/^https?:\/\/[^/]+/, () => webOrigin)
    : webBaseUrl
  return {
    provider: isGitLab ? 'gitlab' : 'other',
    slug,
    owner: null,
    name: null,
    host: host === 'gitlab.com' ? null : host,
    webUrl: isSshAliasWithoutWebOrigin(repo, host) ? null : resolvedWebUrl
  }
}
