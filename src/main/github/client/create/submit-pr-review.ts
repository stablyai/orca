import type {
  GitHubPRReviewSubmitInput,
  GitHubPRReviewSubmitResult
} from '../../../../shared/github/comments/comment-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import { classifyGhError } from '../../api/gh-error-classification'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import {
  codeHostFailure,
  classifiedFailure,
  type CodeHostFailure
} from '../../../../shared/source-control/code-host-failure-copy'
import { githubBodyMediaHeaders } from '../../attachments/body-image-urls'
import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'

export function buildPRReviewRequestBody(
  input: Pick<GitHubPRReviewSubmitInput, 'commitId' | 'event' | 'body' | 'comments'>
): Record<string, unknown> {
  const body = input.body.trim()
  return {
    commit_id: input.commitId,
    event: input.event,
    ...(body ? { body } : {}),
    comments: input.comments.map((comment) => ({
      path: comment.path,
      body: comment.body,
      line: comment.line,
      side: 'RIGHT',
      ...(typeof comment.startLine === 'number' && comment.startLine !== comment.line
        ? { start_line: comment.startLine, start_side: 'RIGHT' }
        : {})
    }))
  }
}

type GhExecOptions = Awaited<ReturnType<typeof resolveGitHubRepoExecution>>['ghOptions']
type ReviewRequest = Pick<GitHubPRReviewSubmitInput, 'commitId' | 'event' | 'body' | 'comments'>

/** Submits a whole review (summary, verdict and every pending line comment) in one request. */
export async function submitPRReview(
  args: GitHubPRReviewSubmitInput & {
    connectionId?: string | null
    localGitOptions?: LocalGitExecOptions
  }
): Promise<GitHubPRReviewSubmitResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    args.repoPath,
    args.prRepo,
    args.connectionId,
    args.localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  const pullPath = `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${args.prNumber}`
  await acquire()
  try {
    try {
      // Why: stdin carries the comments array and keeps long bodies off argv, which Windows caps at 32K chars.
      const { stdout } = await ghExecFileAsync(
        ['api', ...reviewMediaHeaders(args), '-X', 'POST', `${pullPath}/reviews`, '--input', '-'],
        { ...ghOptions, stdin: JSON.stringify(buildPRReviewRequestBody(args)) }
      )
      return reviewResult(stdout, false)
    } catch (err) {
      const detail = githubApiErrorDetail(extractExecError(err).stdout)
      if (!detail || !/one pending review/i.test(detail)) {
        throw err
      }
      // Why: a review started on github.com blocks a new one; finish that review instead of deleting its drafts.
      return await submitIntoGitHubPendingReview(pullPath, args, ghOptions)
    }
  } catch (err) {
    return reviewFailure(err)
  } finally {
    // Why: sidebar and Checks review state must not keep showing the pre-review decision.
    invalidateReviewLookupsAfterPRMutation(args.repoPath, args.connectionId)
    release()
  }
}

function reviewMediaHeaders(review: ReviewRequest): string[] {
  return githubBodyMediaHeaders([review.body, ...review.comments.map((c) => c.body)].join('\n'))
}

function reviewFailure(err: unknown): CodeHostFailure {
  const { stderr, stdout } = extractExecError(err)
  const detail = githubApiErrorDetail(stdout)
  const reason = `${stderr}\n${detail ?? ''}`.toLowerCase()
  if (reason.includes('your own pull request')) {
    return codeHostFailure('github.reviewOwnPullRequest')
  }
  if (!reason.includes('rate limit') && /http 403|not accessible/.test(reason)) {
    return codeHostFailure('github.pullRequestPermissionDenied')
  }
  if (reason.includes('http 404')) {
    return codeHostFailure('github.pullRequestNotFound')
  }
  const classified = classifyGhError(stderr || (err instanceof Error ? err.message : ''))
  // Why: gh's stderr only says "Unprocessable Entity"; GitHub's reason (e.g. a line outside the diff) is in the body.
  if (detail && (classified.type === 'validation_error' || classified.type === 'unknown')) {
    return codeHostFailure('invalidRequest', detail)
  }
  return classifiedFailure(classified)
}

function reviewResult(stdout: string, includedGitHubDrafts: boolean): GitHubPRReviewSubmitResult {
  const data: unknown = JSON.parse(stdout)
  const id = data && typeof data === 'object' && 'id' in data ? data.id : undefined
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    return codeHostFailure('github.unexpectedResponse')
  }
  const url = data && typeof data === 'object' && 'html_url' in data ? data.html_url : undefined
  return {
    ok: true,
    reviewId: id,
    url: typeof url === 'string' ? url : '',
    ...(includedGitHubDrafts ? { includedGitHubDrafts: true } : {})
  }
}

async function submitIntoGitHubPendingReview(
  pullPath: string,
  review: ReviewRequest,
  ghOptions: GhExecOptions
): Promise<GitHubPRReviewSubmitResult> {
  // Only the viewer's own pending review is visible to them, so the first PENDING entry is theirs.
  const { stdout: listed } = await ghExecFileAsync(
    [
      'api',
      `${pullPath}/reviews?per_page=100`,
      '--paginate',
      '--jq',
      '.[] | select(.state == "PENDING") | "\\(.id) \\(.node_id) \\(.commit_id)"'
    ],
    ghOptions
  )
  const [idText, nodeId, commitId] = (listed.trim().split('\n')[0] ?? '').split(' ')
  const reviewId = Number(idText)
  if (!Number.isSafeInteger(reviewId) || reviewId < 1 || !nodeId) {
    return codeHostFailure('github.reviewPendingElsewhere')
  }
  // Why: a pending review keeps the commit it started on, so finishing it would record the verdict on code other than what is shown.
  if (commitId !== review.commitId) {
    return codeHostFailure('github.reviewPendingOnOtherCommit')
  }
  // Why: a retry after a failed event POST must not re-add threads GitHub already accepted.
  const alreadyAdded = await reviewThreadKeysInReview(pullPath, reviewId, ghOptions)
  const comments = review.comments.filter((comment) => !alreadyAdded.has(reviewThreadKey(comment)))
  if (comments.length > 0) {
    await ghExecFileAsync(['api', 'graphql', '--input', '-'], {
      ...ghOptions,
      // Why: argv looks read-only, but stdin carries a mutation; a retry would duplicate threads.
      idempotent: false,
      stdin: JSON.stringify(buildAddReviewThreadsRequest(nodeId, comments))
    })
  }
  const body = review.body.trim()
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      ...reviewMediaHeaders(review),
      '-X',
      'POST',
      `${pullPath}/reviews/${reviewId}/events`,
      '--input',
      '-'
    ],
    { ...ghOptions, stdin: JSON.stringify({ event: review.event, ...(body ? { body } : {}) }) }
  )
  return reviewResult(stdout, true)
}

function reviewThreadKey(comment: {
  path: string
  line: number | null
  startLine?: number | null
  body: string
}): string {
  const start =
    typeof comment.startLine === 'number' && comment.startLine !== comment.line
      ? comment.startLine
      : null
  return JSON.stringify([
    comment.path,
    start,
    comment.line,
    comment.body.replace(/\r\n/g, '\n').trim()
  ])
}

async function reviewThreadKeysInReview(
  pullPath: string,
  reviewId: number,
  ghOptions: GhExecOptions
): Promise<Set<string>> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      `${pullPath}/reviews/${reviewId}/comments?per_page=100`,
      '--paginate',
      '--jq',
      '.[] | [.path, (.line // .original_line), (.start_line // .original_start_line), .body] | @json'
    ],
    ghOptions
  )
  const keys = new Set<string>()
  for (const row of stdout.split('\n')) {
    if (!row.trim()) {
      continue
    }
    const [path, line, startLine, body]: unknown[] = JSON.parse(row)
    if (typeof path === 'string' && typeof body === 'string') {
      keys.add(
        reviewThreadKey({
          path,
          line: typeof line === 'number' ? line : null,
          startLine: typeof startLine === 'number' ? startLine : null,
          body
        })
      )
    }
  }
  return keys
}

/** One GraphQL request that adds every Orca comment to an existing pending review. */
export function buildAddReviewThreadsRequest(
  pullRequestReviewId: string,
  comments: ReviewRequest['comments']
): { query: string; variables: Record<string, unknown> } {
  const variables: Record<string, unknown> = { reviewId: pullRequestReviewId }
  const declarations = ['$reviewId: ID!']
  const fields = comments.map((comment, index) => {
    variables[`path${index}`] = comment.path
    variables[`body${index}`] = comment.body
    variables[`line${index}`] = comment.line
    declarations.push(`$path${index}: String!`, `$body${index}: String!`, `$line${index}: Int!`)
    let range = ''
    if (typeof comment.startLine === 'number' && comment.startLine !== comment.line) {
      variables[`start${index}`] = comment.startLine
      declarations.push(`$start${index}: Int!`)
      range = `, startLine: $start${index}, startSide: RIGHT`
    }
    return `t${index}: addPullRequestReviewThread(input: { pullRequestReviewId: $reviewId, path: $path${index}, body: $body${index}, line: $line${index}, side: RIGHT${range} }) { thread { id } }`
  })
  return {
    query: `mutation(${declarations.join(', ')}) {\n${fields.join('\n')}\n}`,
    variables
  }
}

/** GitHub's own error text from a failed `gh api` response body, when it has any. */
export function githubApiErrorDetail(stdout: string): string | null {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') {
    return null
  }
  const errors = 'errors' in data && Array.isArray(data.errors) ? data.errors : []
  const messages = errors.flatMap((entry: unknown): string[] => {
    if (typeof entry === 'string') {
      return [entry]
    }
    if (entry && typeof entry === 'object' && 'message' in entry) {
      const field = 'field' in entry && typeof entry.field === 'string' ? `${entry.field} ` : ''
      return typeof entry.message === 'string' ? [`${field}${entry.message}`] : []
    }
    return []
  })
  if (messages.length > 0) {
    return messages.join('; ')
  }
  return 'message' in data && typeof data.message === 'string' ? data.message : null
}
