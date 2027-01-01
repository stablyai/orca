import { createHash } from 'node:crypto'
import {
  withGitHubRepoExecution,
  ghRepoExecOptions,
  githubRepoContext,
  getRemoteUrlForRepo,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import { isSafePushTargetRemoteUrl } from '#shared/git/remotes/git-push-target-validation'
import type { GitPushTarget } from '#shared/worktree/types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'

import { getGitHubApiRepositoryForRemote } from '../../repositories/github-api-repository-remote-probe'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { remoteUrlUsesSshTransport } from '../../repositories/github-remote-identity-parsing'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { isNotFoundGhError } from './../gh-error-predicates'
import {
  exactRepositoryCandidates,
  resolvePullRequestLookupCandidates
} from './../pull-request-lookup-candidates'
export function pickPushRemoteUrl(args: {
  originUrl: string | null
  cloneUrl: string
  sshUrl: string
}): string {
  const { originUrl, cloneUrl, sshUrl } = args
  // Enterprise SSH-over-443 hosts can use ssh.<enterprise-host>, not just ssh.github.com.
  if (
    originUrl &&
    (remoteUrlUsesSshTransport(originUrl) || /:\/\/(?:[^@/]+@)?ssh\./i.test(originUrl)) &&
    isSafePushTargetRemoteUrl(sshUrl)
  ) {
    return sshUrl
  }
  return cloneUrl
}

// isSafeGitRemoteName allows 100 characters; ensureUniqueRemoteName can append `-99`.
const MAX_REMOTE_NAME_LENGTH = 97

export function sanitizeRemoteName(owner: string, repo: string): string {
  const slug = `${owner}-${repo}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  const name = slug ? `pr-${slug}` : 'pr-head'
  if (name.length <= MAX_REMOTE_NAME_LENGTH) {
    return name
  }
  const hash = createHash('sha256').update(`${owner}/${repo}`.toLowerCase()).digest('hex')
  return `${name.slice(0, MAX_REMOTE_NAME_LENGTH - 13)}-${hash.slice(0, 12)}`
}

/** Keep maintainer permissions outside the persisted GitPushTarget shape. */
export type PullRequestPushTarget = {
  pushTarget: GitPushTarget
  /** false when the PR has "Allow edits from maintainers" off; a push may be rejected. */
  maintainerCanModify?: boolean
}

export async function getPullRequestPushTarget(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  requireOpen?: { head: GitHubApiRepository; base?: GitHubApiRepository }
): Promise<PullRequestPushTarget | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const context = githubRepoContext(repoPath, connectionId, localGitOptions)
    const ghOptions = ghRepoExecOptions(context)
    const configured = await resolvePullRequestLookupCandidates(
      repoPath,
      preference,
      connectionId,
      localGitOptions
    )
    // A linked PR URL overrides the default remote. Do not retry its number in another repository.
    const candidates = requireOpen
      ? exactRepositoryCandidates(configured, requireOpen.base).slice(0, 1)
      : configured
    if (candidates.length === 0) {
      return null
    }

    await acquire()
    try {
      let prStdout = ''
      let matchedRepository: GitHubApiRepository | null = null
      for (const candidate of candidates) {
        try {
          const { stdout } = await ghExecFileAsync(
            ['api', `repos/${candidate.owner}/${candidate.repo}/pulls/${prNumber}`],
            { ...ghOptions, ...githubHostExecOptions(candidate) }
          )
          prStdout = stdout
          matchedRepository = candidate
          break
        } catch (error) {
          // Fork origin may differ from the upstream PR namespace; exhaust candidate repositories.
          if (isNotFoundGhError(error)) {
            continue
          }
          throw error
        }
      }
      if (!prStdout || !matchedRepository) {
        return null
      }
      const origin = await getGitHubApiRepositoryForRemote(
        repoPath,
        'origin',
        connectionId,
        localGitOptions
      )
      const pr: {
        number?: number
        state?: string
        maintainer_can_modify?: boolean
        head?: {
          ref?: string
          repo?: {
            full_name?: string
            clone_url?: string
            ssh_url?: string
            owner?: { login?: string }
            name?: string
          } | null
        }
      } = JSON.parse(prStdout)
      const headRepo = pr.head?.repo
      const branchName = pr.head?.ref?.trim()
      const owner = headRepo?.owner?.login?.trim()
      const repo = headRepo?.name?.trim() ?? headRepo?.full_name?.split('/')[1]?.trim()
      const cloneUrl = headRepo?.clone_url?.trim()
      const sshUrl = headRepo?.ssh_url?.trim()
      const maintainerCanModify =
        typeof pr.maintainer_can_modify === 'boolean' ? pr.maintainer_can_modify : undefined
      if (!owner || !repo || !branchName || !cloneUrl || !sshUrl) {
        return null
      }
      const headKey = githubRepoIdentityKey({ owner, repo, host: matchedRepository.host })
      if (
        requireOpen &&
        (pr.number !== prNumber ||
          pr.state !== 'open' ||
          githubRepoIdentityKey(requireOpen.head) !== headKey)
      ) {
        return null
      }
      if (origin && githubRepoIdentityKey(origin) === headKey) {
        return {
          pushTarget: { remoteName: 'origin', branchName },
          ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
        }
      }

      let originUrl: string | null = null
      try {
        const rawOriginUrl = await getRemoteUrlForRepo(context, 'origin')
        originUrl = rawOriginUrl?.trim() || null
      } catch {
        originUrl = null
      }
      return {
        pushTarget: {
          remoteName: sanitizeRemoteName(owner, repo),
          branchName,
          remoteUrl: pickPushRemoteUrl({ originUrl, cloneUrl, sshUrl })
        },
        ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
      }
    } finally {
      release()
    }
  })
}
