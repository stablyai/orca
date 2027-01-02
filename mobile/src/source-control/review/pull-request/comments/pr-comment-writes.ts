import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import { defineHostMutation } from '../../../../query/host-mutation'
import { translate } from '../../../../i18n/mobile-i18n'
import { isLogicalClientCutoverError } from '../../../../transport/connection/logical-client-cutover-error'
import {
  isRpcDeliveryUnknown,
  markRpcDeliveryUnknown
} from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { readRememberedWrite } from '../../../../transport/rpc/remembered-write'
import type { UnvalidatedRpcRequestPort } from '../../../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  fetchAddIssueComment,
  fetchAddPRReviewCommentReply,
  fetchDeleteIssueComment,
  fetchResolveReviewThread,
  fetchUpdateIssueComment
} from '../../github-operations/github-pr-mutations'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import { fetchAddPRReviewComment } from '../../github-operations/github-pr-review-line-mutations'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import {
  patchPrDetails,
  prQueryKeys,
  type GitLabMrDetailsInput,
  type PrDetailsInput,
  type PrQueryScope
} from '../mobile-pr-queries'
import { readGitLabMrComments, sendGitLabCommentWrite } from './gitlab-pr-comment-writes'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import { acceptPrComments, readPrComments } from './pr-comment-read'
import type {
  AddRootCommentParams,
  DeleteCommentParams,
  EditCommentParams,
  ReplyParams,
  ResolveParams
} from './pr-comment-actions'

export type PrCommentWrite =
  | { kind: 'reply'; params: ReplyParams }
  | { kind: 'resolve'; params: ResolveParams }
  | { kind: 'root'; params: AddRootCommentParams }
  | { kind: 'edit'; params: EditCommentParams }
  | { kind: 'delete'; params: DeleteCommentParams }
  | {
      kind: 'line'
      params: {
        prNumber: number
        commitId: string
        path: string
        line: number
        startLine?: number
        body: string
      }
    }

/** The cached details a comment write lands in, or null when none are loaded for this PR. */
type PrCommentTarget =
  | { provider: 'github'; key: QueryKey; input: PrDetailsInput }
  | { provider: 'gitlab'; key: QueryKey; input: GitLabMrDetailsInput }
  | null

type PrCommentWriteVars = {
  provider?: PrSidebarProvider
  worktreeId: string
  prNumber?: number
  prRepo: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
  target: PrCommentTarget
  write: PrCommentWrite
  /** The host keeps a new comment's answer under it, for a lost reply. */
  clientWriteId: string
  /** Names the comment the write created, before its re-read. */
  onPosted?: (commentId: number) => void
}

export function prCommentTarget(queries: PrQueryScope | null): PrCommentTarget {
  const { detailsKey } = prQueryKeys(queries)
  if (!detailsKey || !queries) {
    return null
  }
  if (queries.provider === 'gitlab' && queries.gitlabDetailsInput) {
    return { provider: 'gitlab', key: detailsKey, input: queries.gitlabDetailsInput }
  }
  return queries.detailsInput
    ? { provider: 'github', key: detailsKey, input: queries.detailsInput }
    : null
}

function sendWrite(
  client: UnvalidatedRpcRequestPort,
  vars: PrCommentWriteVars
): Promise<GitHubPrMutationOutcome> {
  const { provider = 'github', worktreeId, prRepo, gitlabProject = null, write } = vars
  if (provider === 'gitlab') {
    const iid = vars.prNumber || (vars.target?.provider === 'gitlab' ? vars.target.input.iid : 0)
    return sendGitLabCommentWrite(client, { worktreeId, iid, projectRef: gitlabProject, write })
  }
  switch (write.kind) {
    case 'reply':
      return fetchAddPRReviewCommentReply(client, worktreeId, { ...write.params, prRepo })
    case 'resolve':
      return fetchResolveReviewThread(client, worktreeId, { ...write.params, prRepo })
    case 'root':
      return fetchAddIssueComment(client, worktreeId, { ...write.params, prRepo })
    case 'edit':
      return fetchUpdateIssueComment(client, write.params)
    case 'delete':
      return fetchDeleteIssueComment(client, write.params)
    case 'line':
      return fetchAddPRReviewComment(client, worktreeId, { ...write.params, prRepo })
  }
}

function mapComments(
  details: GitHubWorkItemDetails,
  change: (comment: PRComment) => PRComment | null
): GitHubWorkItemDetails {
  return { ...details, comments: details.comments.flatMap((comment) => change(comment) ?? []) }
}

// What the write does to the shown comments before the host answers; new comments are drawn by their screens.
function applyWrite(comments: readonly PRComment[], write: PrCommentWrite): PRComment[] {
  switch (write.kind) {
    case 'resolve':
      return comments.map((comment) =>
        comment.threadId === write.params.threadId
          ? { ...comment, isResolved: write.params.resolve }
          : comment
      )
    case 'edit':
      return comments.map((comment) =>
        comment.id === write.params.commentId ? { ...comment, body: write.params.body } : comment
      )
    case 'delete':
      return comments.filter((comment) => comment.id !== write.params.commentId)
    case 'reply':
    case 'root':
    case 'line':
      return [...comments]
  }
}

// What a write sets, so a later write to the same thing replaces one still waiting; a new comment sets nothing.
function writeSubject(write: PrCommentWrite): string | null {
  switch (write.kind) {
    case 'resolve':
      return `thread:${write.params.threadId}`
    case 'edit':
    case 'delete':
      return `comment:${write.params.commentId}`
    case 'reply':
    case 'root':
    case 'line':
      return null
  }
}

// Puts back only what this write changed, so another write that settled meanwhile keeps its result.
function revertWrite(
  current: GitHubWorkItemDetails,
  before: GitHubWorkItemDetails,
  write: PrCommentWrite
): GitHubWorkItemDetails {
  const was = new Map(before.comments.map((comment) => [comment.id, comment]))
  switch (write.kind) {
    case 'resolve':
      return mapComments(current, (comment) => {
        const old = comment.threadId === write.params.threadId ? was.get(comment.id) : undefined
        return old ? { ...comment, isResolved: old.isResolved } : comment
      })
    case 'edit': {
      const old = was.get(write.params.commentId)
      return mapComments(current, (comment) =>
        old && comment.id === old.id ? { ...comment, body: old.body } : comment
      )
    }
    case 'delete': {
      const index = before.comments.findIndex((comment) => comment.id === write.params.commentId)
      if (index === -1 || current.comments.some((c) => c.id === write.params.commentId)) {
        return current
      }
      const comments = [...current.comments]
      comments.splice(Math.min(index, comments.length), 0, before.comments[index])
      return { ...current, comments }
    }
    case 'reply':
    case 'root':
    case 'line':
      return current
  }
}

function unconfirmed(): Error {
  return new Error(
    translate(
      'session.failure.unconfirmed',
      "Couldn't confirm whether this was sent. It hasn't been resent."
    )
  )
}

// Whether the re-read comments show this write, or undefined when they can't tell.
function writeLanded(comments: readonly PRComment[], write: PrCommentWrite): boolean | undefined {
  switch (write.kind) {
    case 'resolve': {
      const thread = comments.filter((comment) => comment.threadId === write.params.threadId)
      return thread.length > 0
        ? thread.every((comment) => (comment.isResolved === true) === write.params.resolve)
        : undefined
    }
    case 'edit': {
      const edited = comments.find((comment) => comment.id === write.params.commentId)
      return edited ? edited.body === write.params.body : undefined
    }
    case 'delete':
      // An empty list may be a read whose every source failed.
      return comments.length > 0
        ? !comments.some((comment) => comment.id === write.params.commentId)
        : undefined
    case 'reply':
    case 'root':
    case 'line':
      return undefined
  }
}

type CommentsRead = { comments: PRComment[] | null; order: number }
/** `commentId`: the comment the write created; absent for other writes. */
type CommentWriteResult = CommentsRead & { commentId?: number }

// Re-reads issued per details entry, and the latest one accepted: two writes' re-reads can land out of order.
// `pending`: writes still waiting for their answer, which another write's re-read may not show yet.
type CommentReads = { issued: number; accepted: number; pending: Map<string, PrCommentWrite> }
const commentReads = new Map<string, CommentReads>()

function commentReadsFor(key: QueryKey): CommentReads {
  const slot = hashKey(key)
  const reads = commentReads.get(slot) ?? { issued: 0, accepted: 0, pending: new Map() }
  commentReads.set(slot, reads)
  return reads
}

/** Ends a write's hold on the shown comments, however it ended. */
export function forgetPrCommentWrite(target: PrCommentTarget, write: PrCommentWrite): void {
  const subject = writeSubject(write)
  const pending = target && commentReadsFor(target.key).pending
  if (subject && pending?.get(subject) === write) {
    pending.delete(subject)
  }
}

async function readComments(client: RpcClient, vars: PrCommentWriteVars): Promise<CommentsRead> {
  if (!vars.target) {
    return { comments: null, order: 0 }
  }
  const reads = commentReadsFor(vars.target.key)
  reads.issued += 1
  const order = reads.issued
  if (vars.target.provider === 'gitlab') {
    return {
      comments: await readGitLabMrComments(client, vars.worktreeId, vars.target.input),
      order
    }
  }
  return { comments: await readPrComments(client, vars.worktreeId, vars.target.input), order }
}

// An older re-read than one already shown says nothing newer, so it is dropped.
function acceptCommentsRead(queryClient: QueryClient, key: QueryKey, read: CommentsRead): void {
  const reads = commentReadsFor(key)
  if (read.order > 0 && read.order < reads.accepted) {
    return
  }
  reads.accepted = Math.max(reads.accepted, read.order)
  acceptPrComments(
    queryClient,
    key,
    read.comments && [...reads.pending.values()].reduce(applyWrite, read.comments)
  )
}

/** Runs the write's request over `sendRequest`, then re-reads only the comments: one host GitHub call, not the whole PR. */
async function settleWrite(
  client: RpcClient,
  vars: PrCommentWriteVars,
  sendRequest: UnvalidatedRpcRequestPort['sendRequest']
): Promise<CommentWriteResult> {
  // The settle helpers report a dropped reply as a failure; keep its identity so a write the host may have
  // applied is settled by `confirm` instead of being rolled back as refused.
  let lost: Error | null = null
  const outcome = await sendWrite(
    {
      sendRequest: (method, params, options) =>
        sendRequest(method, params, options).catch((error: unknown) => {
          if (
            error instanceof Error &&
            (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error))
          ) {
            lost = error
          }
          throw error
        })
    },
    vars
  )
  if (!outcome.ok) {
    throw lost ?? new Error(outcome.error)
  }
  if (outcome.commentId !== undefined) {
    vars.onPosted?.(outcome.commentId)
  }
  const read = await readComments(client, vars).catch(() => ({ comments: null, order: 0 }))
  return { ...read, commentId: outcome.commentId }
}

export const prCommentWrite = defineHostMutation({
  offline: 'draft',
  send: (client: RpcClient, vars: PrCommentWriteVars): Promise<CommentWriteResult> =>
    settleWrite(client, vars, (method, params, options) =>
      client.sendRequest(
        method,
        writeSubject(vars.write) === null
          ? Object.assign({ clientWriteId: vars.clientWriteId }, params)
          : params,
        options
      )
    ),
  // A lost reply is never settled by sending again. Resolve, edit and delete leave a mark in the host's comments;
  // for a new comment the host is asked, and one it can't answer for (older or restarted) stays unknown with its text.
  confirm: async (client: RpcClient, vars: PrCommentWriteVars): Promise<CommentWriteResult> => {
    if (writeSubject(vars.write) === null) {
      return settleWrite(client, vars, async (method, _params, options) => {
        const answer = await readRememberedWrite(client, method, vars.clientWriteId, options).catch(
          (error: unknown) => {
            if (isLogicalClientCutoverError(error)) {
              throw error
            }
            return null
          }
        )
        if (!answer) {
          throw markRpcDeliveryUnknown(unconfirmed())
        }
        return answer
      })
    }
    const read = await readComments(client, vars).catch(() => null)
    const landed = read?.comments ? writeLanded(read.comments, vars.write) : undefined
    if (landed === false) {
      throw new Error(
        translate('session.usePrCommentActions.actionFailed', 'Comment action failed')
      )
    }
    if (landed === undefined || !read) {
      // Still unknown: keep the optimistic state rather than roll back a write that may have landed.
      throw markRpcDeliveryUnknown(unconfirmed())
    }
    return read
  },
  optimistic: {
    keys: (_hostId, vars) => (vars.target ? [vars.target.key] : []),
    apply: (queryClient, _hostId, vars) => {
      if (vars.target) {
        const subject = writeSubject(vars.write)
        if (subject) {
          commentReadsFor(vars.target.key).pending.set(subject, vars.write)
        }
        patchPrDetails(queryClient, vars.target.key, (details) => ({
          ...details,
          comments: applyWrite(details.comments, vars.write)
        }))
      }
    },
    revert: (queryClient, vars, snapshot) => {
      for (const [queryKey, before] of snapshot) {
        if (before && typeof before === 'object') {
          const snapshotEntry: unknown = 'details' in before ? before.details : before
          patchPrDetails(queryClient, queryKey, (current) =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the snapshot holds this details entry (or its GitLab wrapper), taken before `apply`.
            revertWrite(current, snapshotEntry as GitHubWorkItemDetails, vars.write)
          )
        }
      }
    }
  },
  accept: (queryClient, _hostId, vars, read) => {
    if (vars.target) {
      forgetPrCommentWrite(vars.target, vars.write)
      acceptCommentsRead(queryClient, vars.target.key, read)
    }
  }
})
