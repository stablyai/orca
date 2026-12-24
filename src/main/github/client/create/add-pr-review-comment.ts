import { githubBodyMediaHeaders } from '../../attachments/body-image-urls'
import type {
  GitHubCommentResult,
  GitHubPRReviewCommentInput
} from '../../../../shared/github/comments/comment-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { acquire, release } from '../../execution/github-operation-slots'
import { classifyGhError } from '../../api/gh-error-classification'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { mapReviewCommentResponse } from './../map/review-comment-response'
import {
  codeHostFailure,
  classifiedFailure
} from '../../../../shared/source-control/code-host-failure-copy'
export async function addPRReviewComment(
  args: GitHubPRReviewCommentInput & {
    connectionId?: string | null
    localGitOptions?: LocalGitExecOptions
  }
): Promise<GitHubCommentResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    args.repoPath,
    args.prRepo,
    args.connectionId,
    args.localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const payload: Record<string, unknown> = {
      body: args.body,
      commit_id: args.commitId,
      path: args.path,
      line: args.line,
      side: 'RIGHT'
    }
    if (typeof args.startLine === 'number' && args.startLine !== args.line) {
      payload.start_line = args.startLine
      payload.start_side = 'RIGHT'
    }
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...githubBodyMediaHeaders(args.body),
        '-X',
        'POST',
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${args.prNumber}/comments`,
        '-H',
        'Content-Type: application/json; charset=utf-8',
        '--input',
        '-'
      ],
      {
        ...ghOptions,
        stdin: JSON.stringify(payload)
      }
    )
    const data = JSON.parse(stdout) as Parameters<typeof mapReviewCommentResponse>[0]
    // Reject synthetic fallback IDs that replies and reactions could otherwise target.
    if (typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || data.id < 1) {
      return codeHostFailure('github.unexpectedResponse')
    }
    return {
      ok: true,
      comment: await mapReviewCommentResponse(data, args.body, args.path, args.line, args.startLine)
    }
  } catch (err) {
    const stderr =
      extractExecError(err).stderr.trim() || (err instanceof Error ? err.message : String(err))
    return classifiedFailure(classifyGhError(stderr))
  } finally {
    release()
  }
}

export async function addPRReviewCommentReply(
  repoPath: string,
  prNumber: number,
  commentId: number,
  body: string,
  threadId?: string,
  path?: string,
  line?: number,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubCommentResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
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
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${prNumber}/comments/${commentId}/replies`,
        '-H',
        'Content-Type: application/json; charset=utf-8',
        '--input',
        '-'
      ],
      {
        ...ghOptions,
        stdin: JSON.stringify({ body })
      }
    )
    const data = JSON.parse(stdout) as Parameters<typeof mapReviewCommentResponse>[0]
    if (typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || data.id < 1) {
      return codeHostFailure('github.unexpectedResponse')
    }
    return {
      ok: true,
      comment: await mapReviewCommentResponse(data, body, path, line, undefined, threadId)
    }
  } catch (err) {
    const stderr =
      extractExecError(err).stderr.trim() || (err instanceof Error ? err.message : String(err))
    return classifiedFailure(classifyGhError(stderr))
  } finally {
    release()
  }
}
