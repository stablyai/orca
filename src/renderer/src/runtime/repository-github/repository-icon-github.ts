import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  githubAvatarIcon,
  githubAvatarSlug,
  type RepoIcon
} from '../../../../shared/repository/appearance/repo-icon'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import { isKeyedByWwwGitHubRemote } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type ResolveRepositoryGitHubAvatarOptions = {
  forceLive?: boolean
}

export type RepositoryGitHubAvatarResolution = {
  repoIcon: RepoIcon | null
  upstream: GitHubRepositoryIdentity | null
}

function resolveRepositoryIdentityLive(
  runtimeTarget: RuntimeClientTarget,
  repo: Repo,
  method: 'github.repoUpstream' | 'github.repoSlug',
  localCall: (args: {
    repoPath: string
    repoId: string
  }) => Promise<GitHubRepositoryIdentity | null>
): Promise<GitHubRepositoryIdentity | null> {
  return runtimeTarget.kind === 'environment'
    ? callRuntimeRpc<GitHubRepositoryIdentity | null>(
        runtimeTarget,
        method,
        // Only a user act (avatar pick, pasted link) resolves this, so the owning host may start its distro.
        { repo: repo.id, wakeWslDistro: true },
        { timeoutMs: 30_000 }
      )
    : localCall({ repoPath: repo.path, repoId: repo.id })
}

export function resolveRepositoryUpstreamLive(
  runtimeTarget: RuntimeClientTarget,
  repo: Repo
): Promise<GitHubRepositoryIdentity | null> {
  return resolveRepositoryIdentityLive(runtimeTarget, repo, 'github.repoUpstream', (args) =>
    window.api.gh.repoUpstream(args)
  )
}

function resolveRepositorySlugLive(
  runtimeTarget: RuntimeClientTarget,
  repo: Repo
): Promise<GitHubRepositoryIdentity | null> {
  // Only the user's avatar pick reaches this, so it may start a stopped WSL distro.
  return resolveRepositoryIdentityLive(runtimeTarget, repo, 'github.repoSlug', (args) =>
    window.api.gh.repoSlug({ ...args, wakeWslDistro: true })
  )
}

export async function resolveRepositoryGitHubAvatar(
  runtimeTarget: RuntimeClientTarget,
  repo: Repo,
  options: ResolveRepositoryGitHubAvatarOptions = {}
): Promise<RepositoryGitHubAvatarResolution> {
  if (isKeyedByWwwGitHubRemote(repo)) {
    return { repoIcon: null, upstream: null }
  }
  const liveUpstream =
    !options.forceLive && repo.upstream !== undefined
      ? repo.upstream
      : await resolveRepositoryUpstreamLive(runtimeTarget, repo).catch(() => null)
  // Null live upstream is ambiguous; retain the known parent through offline/auth failures.
  const upstream = liveUpstream ?? repo.upstream ?? null
  // Propagate ambiguous origin failures so renamed forks retain stored icons rather than reverting to parents.
  const slug = githubAvatarSlug(await resolveRepositorySlugLive(runtimeTarget, repo), upstream)
  return { repoIcon: slug ? githubAvatarIcon(slug) : null, upstream }
}

function sameRepositoryIdentity(
  a: GitHubRepositoryIdentity | null | undefined,
  b: GitHubRepositoryIdentity | null | undefined
): boolean {
  if (!a || !b) {
    return a === b
  }
  return githubRepoIdentityKey(a) === githubRepoIdentityKey(b)
}

function sameRepoIcon(a: RepoIcon | null | undefined, b: RepoIcon | null | undefined): boolean {
  if (!a || !b) {
    return a === b
  }
  if (a.type !== b.type) {
    return false
  }
  if (a.type === 'image' && b.type === 'image') {
    return a.src === b.src && a.source === b.source && a.label === b.label
  }
  if (a.type === 'emoji' && b.type === 'emoji') {
    return a.emoji === b.emoji
  }
  if (a.type === 'letters' && b.type === 'letters') {
    return a.text === b.text
  }
  return a.type === 'lucide' && b.type === 'lucide' && a.name === b.name
}

export function buildRepositoryGitHubAvatarUpdate(
  repo: Repo,
  resolution: RepositoryGitHubAvatarResolution,
  options: { clearMissingIcon?: boolean } = {}
): Partial<Repo> | null {
  const updates: Partial<Repo> = {}

  if (!sameRepositoryIdentity(repo.upstream, resolution.upstream)) {
    updates.upstream = resolution.upstream
  }

  if (
    (resolution.repoIcon || options.clearMissingIcon) &&
    !sameRepoIcon(repo.repoIcon, resolution.repoIcon)
  ) {
    updates.repoIcon = resolution.repoIcon
  }

  return Object.keys(updates).length > 0 ? updates : null
}
