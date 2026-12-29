import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { CodeHostFailure } from '#shared/source-control/code-host-failure-copy'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { parseGhRateLimitScopeKey } from '../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { ghTokenEnvVarForHost } from '#shared/github/accounts/account-binding'
import type { ChangeIssueComment } from '#shared/rpc-contract/github/github-issue-params'
import type { GitHubRepoExecution } from '../repositories/github-api-repository'
import { readViewerLogin } from '../client/fetch/authenticated-viewer'
import { viewerAuthorship } from '../../source-control/comment-viewer-authorship'
import { githubBodyImageUrls, githubBodyMediaHeaders } from '../attachments/body-image-urls'
import type { GitHubCommentResult, PRComment } from '../../../shared/github/comments/comment-types'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../shared/github/repositories/repository-identity'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
import { acquire, release } from '../execution/github-operation-slots'
import { classifyGhError } from '../api/gh-error-classification'
import {
  ghExecFileAsync,
  ghExecFileWithScopeAsync
} from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  codeHostFailure,
  classifiedFailure
} from '../../../shared/source-control/code-host-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'

// An explicit target keeps replies bound to the conversation; otherwise use the selected source.
export async function addIssueComment(
  repoPath: string,
  issueNumber: number,
  body: string,
  connectionId?: string | null,
  ownerRepoOverride?: OwnerRepo | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference
): Promise<GitHubCommentResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    ownerRepoOverride ??
      (async () =>
        (
          await resolveIssueGitHubApiRepositorySource(
            repoPath,
            preference,
            connectionId,
            localGitOptions
          )
        ).source),
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...githubBodyMediaHeaders(body),
        '-X',
        'POST',
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues/${issueNumber}/comments`,
        '--input',
        '-'
      ],
      { ...ghOptions, stdin: JSON.stringify({ body }) }
    )
    const data: {
      id?: number
      node_id?: string | null
      user: { login: string; avatar_url: string; type?: string } | null
      body?: string
      body_html?: string | null
      created_at?: string
      html_url?: string
    } = JSON.parse(stdout)
    if (typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || data.id < 1) {
      return codeHostFailure('github.unexpectedResponse')
    }
    const comment: PRComment = {
      id: data.id,
      viewerDidAuthor: true,
      reactionSubjectId: data.node_id?.trim() || undefined,
      author: data.user?.login ?? 'You',
      authorAvatarUrl: data.user?.avatar_url ?? '',
      body: data.body ?? body,
      bodyImageUrls: await githubBodyImageUrls(data.body ?? body, data.body_html),
      createdAt: data.created_at ?? new Date().toISOString(),
      url: data.html_url ?? '',
      isBot: data.user?.type === 'Bot'
    }
    return { ok: true, comment }
  } catch (err) {
    const stderr = errorMessage(err)
    return classifiedFailure(classifyGhError(stderr))
  } finally {
    release()
  }
}

const commentWrites = new Map<string, Promise<void>>()

// Pin the active credential before checking ownership. Single-account gh lacks auth token --user.
async function resolvePinnedCommentOptions(
  host: string,
  options: GitHubRepoExecution['ghOptions']
) {
  if (options.ghAccount) {
    return options
  }
  const env = options.env ?? process.env
  const key = ghTokenEnvVarForHost(host)
  if (
    process.platform !== 'win32' &&
    (env[key] || (key === 'GH_TOKEN' ? env.GITHUB_TOKEN : env.GITHUB_ENTERPRISE_TOKEN))
  ) {
    return options
  }
  // A cwd-less or WSL lookup can fall back. Keep the token on the host that returned it.
  const auth = await ghExecFileWithScopeAsync(['auth', 'token', '--hostname', host], options).catch(
    () => null
  )
  const scope = auth && parseGhRateLimitScopeKey(auth.rateLimitScope)
  const token = auth?.stdout.trim()
  if (!scope || !token || /\s/.test(token)) {
    return null
  }
  const childEnv = { ...env, [key]: token }
  if (scope.runtime === 'wsl') {
    addWslEnvKeys(childEnv, [key, 'GH_PROMPT_DISABLED'])
  }
  return {
    ...options,
    ...(process.platform === 'win32'
      ? { cwd: undefined, wslDistro: scope.runtime === 'wsl' ? scope.wslDistro : undefined }
      : {}),
    env: childEnv,
    pinExecutionHost: true
  }
}

export async function changeIssueComment(
  { ownerRepo, ghOptions }: GitHubRepoExecution,
  { number, commentId, baseBody, change }: ChangeIssueComment
): Promise<{ ok: true } | CodeHostFailure> {
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  const endpoint = `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues/comments/${commentId}`
  // Two windows must not both pass the comparison before either has written.
  return runKeyedSerializedOperation(
    commentWrites,
    `${githubRepoIdentityKey(ownerRepo)}:${commentId}`,
    async () => {
      await acquire()
      let dispatched = false
      try {
        const options = await resolvePinnedCommentOptions(ownerRepo.host ?? 'github.com', ghOptions)
        if (!options) {
          return codeHostFailure('github.commentLoginUnavailable')
        }
        const viewer = await readViewerLogin(options)
        if (!viewer) {
          return codeHostFailure('github.commentLoginUnavailable')
        }
        const { stdout } = await ghExecFileAsync(['api', endpoint], options)
        const current: {
          id?: number
          user?: { login?: string }
          issue_url?: string
          body?: string
        } | null = JSON.parse(stdout)
        if (
          current?.id !== commentId ||
          typeof current.body !== 'string' ||
          typeof current.issue_url !== 'string' ||
          typeof current.user?.login !== 'string'
        ) {
          return codeHostFailure('github.unexpectedResponse')
        }
        if (
          !viewerAuthorship(current.user.login, viewer).viewerDidAuthor ||
          !current.issue_url.endsWith(`/issues/${number}`)
        ) {
          return codeHostFailure('github.commentOwnerChanged')
        }
        if (change.kind === 'edit' && current.body === change.body) {
          return { ok: true }
        }
        if (current.body !== baseBody) {
          return codeHostFailure('github.commentChanged')
        }
        dispatched = true
        await (change.kind === 'delete'
          ? ghExecFileAsync(['api', '-X', 'DELETE', endpoint], options)
          : ghExecFileAsync(['api', '-X', 'PATCH', endpoint, '--input', '-'], {
              ...options,
              stdin: JSON.stringify({ body: change.body })
            }))
        return { ok: true }
      } catch (err) {
        const message = errorMessage(err)
        // A gateway can fail after GitHub has applied the change. Reconcile without retrying.
        if (dispatched && classifyGitHubUnavailable(message) === 'server_error') {
          return codeHostFailure('networkError')
        }
        const failure = classifyGhError(message)
        return failure.type === 'not_found' || failure.type === 'permission_denied'
          ? codeHostFailure('github.commentUnavailable')
          : classifiedFailure(failure)
      } finally {
        release()
      }
    }
  )
}
