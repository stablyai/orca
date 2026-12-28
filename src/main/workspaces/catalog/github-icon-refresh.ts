import type { Repo } from '#shared/repository/repo-types'
import {
  githubAvatarIcon,
  refreshedGitHubAvatar,
  type RepoIcon
} from '#shared/repository/appearance/repo-icon'
import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { getProjectProviderIdentity } from '#shared/project/host-setup/project-host-setup-projection'

export function getAutomaticGitHubIconRefresh(
  current: Repo,
  probed: NonNullable<Repo['gitRemoteIdentity']>
): RepoIcon | undefined {
  if (
    (current.upstream?.owner && current.upstream.repo) ||
    current.repoIcon?.type !== 'image' ||
    current.repoIcon.source !== 'github'
  ) {
    return undefined
  }
  const identity = getProjectProviderIdentity({
    upstream: null,
    repoIcon: undefined,
    gitRemoteIdentity: probed
  })
  if (!identity || (identity.host && isUnresolvedSshHostAlias(identity.host))) {
    return undefined
  }
  const icon = refreshedGitHubAvatar(githubAvatarIcon(identity), current.repoIcon)
  return icon.type === 'image' &&
    current.repoIcon.src === icon.src &&
    current.repoIcon.label === icon.label
    ? undefined
    : icon
}
