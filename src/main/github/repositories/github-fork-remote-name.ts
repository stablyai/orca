import { createHash } from 'node:crypto'
import { isSafePushTargetRemoteUrl } from '#shared/git/remotes/git-push-target-validation'
import type { GitPushTarget } from '#shared/worktree/types'
import { parseGitHubRemoteIdentity } from './github-remote-identity-parsing'

// Reserve room for ensureUniqueRemoteName's -99 within the 100-character limit.
const MAX_FORK_REMOTE_NAME_LENGTH = 97

function legacyRemoteName(owner: string, repo: string): string {
  const slug = `${owner}-${repo}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  return slug ? `pr-${slug}` : 'pr-head'
}

export function sanitizeRemoteName(owner: string, repo: string): string {
  const name = legacyRemoteName(owner, repo)
  if (name.length <= MAX_FORK_REMOTE_NAME_LENGTH) {
    return name
  }

  const hash = createHash('sha256')
    .update(`${owner}/${repo}`.toLowerCase())
    .digest('hex')
    .slice(0, 12)
  const prefix = name.slice(0, MAX_FORK_REMOTE_NAME_LENGTH - hash.length - 1).replace(/[.-]+$/, '')
  return `${prefix}-${hash}`
}

export function recoverLegacyForkRemoteName(target: GitPushTarget): GitPushTarget {
  const { remoteName, remoteUrl } = target
  if (
    target.remoteCreated ||
    typeof remoteName !== 'string' ||
    remoteName.length <= MAX_FORK_REMOTE_NAME_LENGTH ||
    typeof remoteUrl !== 'string' ||
    !isSafePushTargetRemoteUrl(remoteUrl)
  ) {
    return target
  }
  const identity = parseGitHubRemoteIdentity(remoteUrl)
  if (!identity || remoteName !== legacyRemoteName(identity.owner, identity.repo)) {
    return target
  }
  return { ...target, remoteName: sanitizeRemoteName(identity.owner, identity.repo) }
}
