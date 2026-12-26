import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { removeFailedGitHubBodyHtml } from '../attachments/body-image-urls'
import { driftError } from './project-error-classification'
import { runGraphql } from './project-graphql'
import type { ProjectGhExecOptions } from './project-host-execution'
import type { GitHubProjectViewError } from '../../../shared/github/projects/project-result-types'
import type { ProjectWorkItemDetailsBySlugArgs } from '../../../shared/github/projects/project-request-types'

type GraphqlResult<T> = Awaited<ReturnType<typeof runGraphql<T>>>
type CommentPageInfo = { hasNextPage: boolean; endCursor: string | null }
export type WorkItemCommentConnection<T> = { nodes: T[]; pageInfo?: CommentPageInfo }

const COMMENT_FIELDS =
  'id databaseId author { login avatarUrl __typename } body bodyHTML createdAt url isMinimized minimizedReason'
const COMMENTS_PAGE = (after: string) =>
  `comments(first:100${after}) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } }`
export const WORK_ITEM_COMMENTS_CONNECTION = COMMENTS_PAGE('')
const nextCommentsQuery = (field: 'issue' | 'pullRequest') =>
  `query($owner:String!, $repo:String!, $num:Int!, $cursor:String!) {
    repository(owner:$owner, name:$repo) { ${field}(number:$num) { ${COMMENTS_PAGE(', after:$cursor')} } }
  }`
type CommentPageResponse<T> = {
  repository?: {
    issue?: { comments?: WorkItemCommentConnection<T> } | null
    pullRequest?: { comments?: WorkItemCommentConnection<T> } | null
  } | null
}

/** Keep a response whose only errors are failed bodyHTML renders; any other GraphQL error fails the read. */
export function tolerateBodyHtmlErrors<T>(
  result: GraphqlResult<T>
): { ok: true; data: T | undefined } | { ok: false; error: GitHubProjectViewError } {
  if (result.ok) {
    return { ok: true, data: result.data }
  }
  try {
    const response: { data?: T; errors?: unknown[] } = JSON.parse(result.raw.stdout)
    if (
      !response.errors?.length ||
      removeFailedGitHubBodyHtml(response.data, response.errors)?.length
    ) {
      return { ok: false, error: result.error }
    }
    return { ok: true, data: response.data }
  } catch {
    return { ok: false, error: result.error }
  }
}

class CommentPageError extends Error {
  constructor(readonly viewError: GitHubProjectViewError) {
    super(viewError.message)
  }
}

/** Why: like the PR conversation reader, a partial thread is an error, never a silently short one. */
export async function readRemainingWorkItemComments<T extends { id: string } | null>(
  item: Pick<ProjectWorkItemDetailsBySlugArgs, 'owner' | 'repo' | 'number' | 'type'>,
  comments: WorkItemCommentConnection<T> | undefined,
  exec: ProjectGhExecOptions | undefined
): Promise<GitHubProjectViewError | null> {
  const field = item.type === 'issue' ? 'issue' : 'pullRequest'
  try {
    await finishSource(comments, async (cursor) => {
      const page = tolerateBodyHtmlErrors(
        await runGraphql<CommentPageResponse<T>>(
          nextCommentsQuery(field),
          { owner: item.owner, repo: item.repo, num: item.number, cursor },
          exec
        )
      )
      if (!page.ok) {
        throw new CommentPageError(page.error)
      }
      return page.data?.repository?.[field]?.comments
    })
    return null
  } catch (error) {
    return error instanceof CommentPageError
      ? error.viewError
      : driftError('comment pages did not complete')
  }
}
