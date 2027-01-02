import { githubBodyImageUrls, githubBodyMediaHeaders } from '../attachments/body-image-urls'
import { validateSlugItemArgs } from './project-argument-validation'
import { projectGhExecOptions } from './project-host-execution'
import { runRest } from './project-rest'
import type { PRComment } from '#shared/github/comments/comment-types'
import type {
  GitHubProjectCommentMutationResult,
  GitHubProjectMutationResult,
  GitHubProjectViewError
} from '#shared/github/projects/project-result-types'
import type {
  AddIssueCommentBySlugArgs,
  DeleteIssueCommentBySlugArgs,
  UpdateIssueCommentBySlugArgs
} from '#shared/github/projects/project-request-types'

type RawIssueCommentResponse = {
  id?: number
  user?: { login?: string; avatar_url?: string; type?: string } | null
  body?: string
  body_html?: string | null
  created_at?: string
  html_url?: string
}

async function mapIssueComment(
  data: RawIssueCommentResponse,
  fallbackBody: string
): Promise<PRComment> {
  return {
    id: data.id ?? Date.now(),
    author: data.user?.login ?? 'You',
    authorAvatarUrl: data.user?.avatar_url ?? '',
    body: data.body ?? fallbackBody,
    bodyImageUrls: await githubBodyImageUrls(data.body ?? fallbackBody, data.body_html),
    createdAt: data.created_at ?? new Date().toISOString(),
    url: data.html_url ?? '',
    isBot: data.user?.type === 'Bot'
  }
}

function commentBodyError(body: unknown): GitHubProjectViewError | null {
  return typeof body === 'string' && body.trim()
    ? null
    : {
        type: 'validation_error',
        message: 'Comment body required.',
        reason: 'comment_body_required'
      }
}

function sendCommentBody<T>(
  args: { host?: string; body: string },
  request: string[]
): ReturnType<typeof runRest<T>> {
  return runRest<T>(
    [...request, '-H', 'Content-Type: application/json; charset=utf-8', '--input', '-'],
    undefined,
    'core',
    { ...projectGhExecOptions(args.host), stdin: JSON.stringify({ body: args.body }) }
  )
}

export async function addIssueCommentBySlug(
  args: AddIssueCommentBySlugArgs
): Promise<GitHubProjectCommentMutationResult> {
  const valid = validateSlugItemArgs(args.owner, args.repo, args.number, 'number')
  if (!valid.ok) {
    return valid
  }
  const bodyError = commentBodyError(args.body)
  if (bodyError) {
    return { ok: false, error: bodyError }
  }
  const result = await sendCommentBody<RawIssueCommentResponse>(args, [
    '-X',
    'POST',
    ...githubBodyMediaHeaders(args.body),
    `repos/${args.owner}/${args.repo}/issues/${args.number}/comments`
  ])
  return result.ok
    ? { ok: true, comment: await mapIssueComment(result.data, args.body) }
    : { ok: false, error: result.error }
}

export async function updateIssueCommentBySlug(
  args: UpdateIssueCommentBySlugArgs
): Promise<GitHubProjectMutationResult> {
  const valid = validateSlugItemArgs(args.owner, args.repo, args.commentId, 'commentId')
  if (!valid.ok) {
    return valid
  }
  const bodyError = commentBodyError(args.body)
  if (bodyError) {
    return { ok: false, error: bodyError }
  }
  const result = await sendCommentBody<unknown>(args, [
    '-X',
    'PATCH',
    `repos/${args.owner}/${args.repo}/issues/comments/${args.commentId}`
  ])
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

export async function deleteIssueCommentBySlug(
  args: DeleteIssueCommentBySlugArgs
): Promise<GitHubProjectMutationResult> {
  const valid = validateSlugItemArgs(args.owner, args.repo, args.commentId, 'commentId')
  if (!valid.ok) {
    return valid
  }
  const result = await runRest<unknown>(
    ['-X', 'DELETE', `repos/${args.owner}/${args.repo}/issues/comments/${args.commentId}`],
    undefined,
    'core',
    { expectEmpty: true, ...projectGhExecOptions(args.host) }
  )
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
