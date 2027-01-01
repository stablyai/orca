import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { githubBodyImageUrls } from '../attachments/body-image-urls'
import { hiddenCommentFields } from '../comments/hidden-comment-fields'
import { assertPositiveInt, validateSlugArgs } from './project-argument-validation'
import { projectGhExecOptions } from './project-host-execution'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import { runGraphql } from './project-graphql'
import {
  readRemainingWorkItemComments,
  tolerateBodyHtmlErrors,
  WORK_ITEM_COMMENTS_CONNECTION,
  type WorkItemCommentConnection
} from './work-item-comment-pages'
import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import { detectRepositoryMergeMetadata } from '../client/detect/repository-merge-metadata'
import { issueStateReasonFieldFromUnknown } from '../client/map/work-item-field-coercion'
import type { PRComment } from '#shared/github/comments/comment-types'
import type {
  GitHubAssignableUser,
  GitHubPRMergeMethodSettings
} from '#shared/github/pull-requests/pull-request-types'
import { extractGitHubLabelData } from '#shared/github/work-items/label-colors'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { ProjectWorkItemDetailsBySlugResult } from '#shared/github/projects/project-result-types'
import type { ProjectWorkItemDetailsBySlugArgs } from '#shared/github/projects/project-request-types'

type RawUser = { login?: string; name?: string | null; avatarUrl?: string | null }
type RawLabel = { name?: string; color?: string }
type RawComment = {
  id: string
  databaseId?: number
  author?: { login?: string; avatarUrl?: string; __typename?: string } | null
  body?: string
  bodyHTML?: unknown
  createdAt?: string
  url?: string
  isMinimized?: boolean
  minimizedReason?: string | null
}
type RawWorkItemContent = {
  id?: string
  number?: number
  title?: string
  url?: string
  state?: string
  stateReason?: string | null
  isDraft?: boolean
  updatedAt?: string
  body?: string
  bodyHTML?: unknown
  headRefName?: string
  baseRefName?: string
  headRefOid?: string
  author?: { login?: string } | null
  labels?: { nodes?: RawLabel[] }
  assignees?: { nodes?: RawUser[] }
  participants?: { nodes?: RawUser[] }
  comments?: WorkItemCommentConnection<RawComment | null>
}

type RawWorkItemDetailsResponse = {
  repository?: {
    issue?: RawWorkItemContent | null
    pullRequest?: RawWorkItemContent | null
  } | null
}

export async function getWorkItemDetailsBySlug(
  args: ProjectWorkItemDetailsBySlugArgs
): Promise<ProjectWorkItemDetailsBySlugResult> {
  const validation = validateSlugArgs(args.owner, args.repo)
  if (!validation.ok) {
    return validation
  }
  const number = assertPositiveInt(args.number, 'number')
  if (!number.ok) {
    return { ok: false, error: number.error }
  }
  if (args.type !== 'issue' && args.type !== 'pr') {
    return {
      ok: false,
      error: { type: 'validation_error', message: 'Invalid type.', reason: 'invalid_item_type' }
    }
  }
  const contentFragment = args.type === 'issue' ? ISSUE_FRAGMENT : PULL_REQUEST_FRAGMENT
  const exec = projectGhExecOptions(args.host)
  const result = await runGraphql<RawWorkItemDetailsResponse>(
    `query($owner:String!, $repo:String!, $num:Int!) {
       repository(owner:$owner, name:$repo) { ${contentFragment} }
     }`,
    { owner: args.owner, repo: args.repo, num: args.number },
    exec
  )
  const read = tolerateBodyHtmlErrors(result)
  if (!read.ok) {
    return read
  }
  const repository = read.data?.repository
  const raw = args.type === 'issue' ? repository?.issue : repository?.pullRequest
  if (!result.ok && typeof raw?.body !== 'string') {
    return { ok: false, error: result.error }
  }
  if (!raw) {
    return {
      ok: false,
      error: { type: 'not_found', message: 'Item not found.', reason: 'item_not_found' }
    }
  }
  const [commentsError, mergeMetadata] = await Promise.all([
    readRemainingWorkItemComments(args, raw.comments, exec),
    args.withMergeMethods && args.type === 'pr' && raw.state === 'OPEN'
      ? detectRepositoryMergeMetadata(
          { owner: args.owner, repo: args.repo, host: githubProjectHost(args.host) },
          raw.baseRefName,
          exec
        )
      : null
  ])
  if (commentsError) {
    return { ok: false, error: commentsError }
  }
  const details = await mapWorkItemDetails(raw, args, mergeMetadata?.mergeMethodSettings)
  return { ok: true, details }
}

const ISSUE_FRAGMENT = `issue(number:$num) {
  id number title url state stateReason updatedAt body bodyHTML author { login }
  labels(first:50) { nodes { name color } }
  assignees(first:50) { nodes { login } }
  participants(first:50) { nodes { login name avatarUrl } }
  ${WORK_ITEM_COMMENTS_CONNECTION}
}`

const PULL_REQUEST_FRAGMENT = `pullRequest(number:$num) {
  id number title url state isDraft updatedAt headRefName baseRefName headRefOid body bodyHTML
  author { login }
  labels(first:50) { nodes { name color } }
  assignees(first:50) { nodes { login } }
  participants(first:50) { nodes { login name avatarUrl } }
  ${WORK_ITEM_COMMENTS_CONNECTION}
}`

async function mapWorkItemDetails(
  raw: RawWorkItemContent,
  args: ProjectWorkItemDetailsBySlugArgs,
  mergeMethodSettings: GitHubPRMergeMethodSettings | undefined
): Promise<GitHubWorkItemDetails> {
  const labelData = extractGitHubLabelData(raw.labels?.nodes)
  const assignees = (raw.assignees?.nodes ?? [])
    .map((assignee) => assignee?.login)
    .filter((login): login is string => typeof login === 'string')
  const comments: PRComment[] = []
  for (const comment of raw.comments?.nodes ?? []) {
    if (!comment || typeof comment.body !== 'string') {
      continue
    }
    comments.push({
      id: typeof comment.databaseId === 'number' ? comment.databaseId : Date.now(),
      author: comment.author?.login ?? '',
      authorAvatarUrl: comment.author?.avatarUrl ?? '',
      body: comment.body,
      bodyImageUrls: await githubBodyImageUrls(comment.body, comment.bodyHTML),
      createdAt: typeof comment.createdAt === 'string' ? comment.createdAt : '',
      url: typeof comment.url === 'string' ? comment.url : '',
      isBot: comment.author?.__typename === 'Bot',
      ...hiddenCommentFields(comment)
    })
  }
  const participants: GitHubAssignableUser[] = []
  for (const participant of raw.participants?.nodes ?? []) {
    if (participant && typeof participant.login === 'string') {
      participants.push({
        login: participant.login,
        name: participant.name ?? null,
        avatarUrl: participant.avatarUrl ?? ''
      })
    }
  }
  const headSha = args.type === 'pr' ? normalizePRCheckHeadSha(raw.headRefOid) : undefined
  const state: 'open' | 'closed' | 'merged' | 'draft' =
    args.type === 'pr'
      ? raw.isDraft
        ? 'draft'
        : raw.state === 'MERGED'
          ? 'merged'
          : raw.state === 'CLOSED'
            ? 'closed'
            : 'open'
      : raw.state === 'CLOSED'
        ? 'closed'
        : 'open'
  return {
    item: {
      id: typeof raw.id === 'string' ? raw.id : '',
      type: args.type,
      number: typeof raw.number === 'number' ? raw.number : args.number,
      title: typeof raw.title === 'string' ? raw.title : '',
      state,
      ...(args.type === 'issue' ? issueStateReasonFieldFromUnknown(raw.stateReason) : {}),
      url: typeof raw.url === 'string' ? raw.url : '',
      ...labelData,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      author: typeof raw.author?.login === 'string' ? raw.author.login : null,
      branchName:
        args.type === 'pr' && typeof raw.headRefName === 'string' ? raw.headRefName : undefined,
      baseRefName:
        args.type === 'pr' && typeof raw.baseRefName === 'string' ? raw.baseRefName : undefined,
      ...(mergeMethodSettings ? { mergeMethodSettings } : {})
    },
    body: typeof raw.body === 'string' ? raw.body : '',
    bodyImageUrls: await githubBodyImageUrls(raw.body, raw.bodyHTML),
    comments,
    participants,
    assignees,
    ...(headSha ? ({ headSha } satisfies AddedReplyField<GitHubWorkItemDetails, 'headSha'>) : {})
  }
}
