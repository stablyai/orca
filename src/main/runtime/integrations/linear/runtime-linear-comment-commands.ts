import { randomUUID } from 'node:crypto'
import { LINEAR_WRITE_BODY_CAP } from '../../../../shared/linear/agent-access'
import {
  addIssueCommentForAgent as addLinearIssueCommentForAgent,
  createIssueAttachment as createLinearIssueAttachment,
  deleteIssueCommentForAgent as deleteLinearIssueCommentForAgent,
  updateIssueCommentForAgent as updateLinearIssueCommentForAgent
} from '../../../linear/issues/linear-issue-comments'
import { LinearWriteFailure } from '../../../linear/issues/linear-issue-write-support'
import {
  linearError,
  type LinearAgentAccessError
} from '../../../linear/issues/context/linear-access-errors'
import type {
  LinearCommentAddRequest,
  LinearAttachRequest,
  LinearCommentEditRequest,
  LinearCommentDeleteRequest,
  LinearCommentDeleteResult,
  LinearCommentEditResult
} from '../../../../shared/linear/agent-access'
import type * as LinearAgentResults from '../../../../shared/linear/agent-result-types'
import type { LinearAgentWriteTarget } from './linear-agent-write-target'
import { runLinearWriteAction } from './runtime-linear-write-action'
import { linearCreateStyleUnconfirmed } from './linear-write-retry'
import {
  linearWriteIssueRef,
  linearCommentResult,
  linearAttachResult
} from './linear-write-results'
import {
  getMatchingLinearCommentWrite,
  getMatchingLinearAttachmentWrite,
  refetchLinearCommentAfterDuplicate,
  refetchLinearAttachmentAfterDuplicate
} from './linear-write-dedupe'
import {
  resolveLinearAgentComment,
  resolveLinearCommentParentId,
  type LinearAgentComment
} from './linear-comment-resolution'
import { RuntimeLinearCommandBase } from './runtime-linear-command-base'

export class RuntimeLinearCommentCommands extends RuntimeLinearCommandBase {
  async linearIssueAddComment(
    params: LinearCommentAddRequest,
    cancellation?: AbortSignal,
    /** The issue the caller already checked; resolving again could pick another after a relink. */
    checkedTarget?: LinearAgentWriteTarget
  ): Promise<LinearAgentResults.LinearCommentAddResult> {
    if (params.body.length > LINEAR_WRITE_BODY_CAP) {
      throw linearError('linear_body_too_large', 'Linear comment body is too large.')
    }
    const writeId = params.writeId ?? randomUUID()
    const {
      owner: { target },
      result
    } = await runLinearWriteAction(
      async (signal) => {
        const target = checkedTarget ?? (await this.resolveLinearAgentWriteTarget(params, signal))
        const parentId = params.replyTo
          ? await resolveLinearCommentParentId(
              target.issue.id,
              params.replyTo,
              target.workspaceId,
              signal
            )
          : null
        const existing =
          params.writeId !== undefined
            ? await getMatchingLinearCommentWrite(
                writeId,
                target.issue.id,
                parentId,
                target.workspaceId,
                true,
                signal
              )
            : null
        return { target, parentId, existing }
      },
      async ({ target, parentId, existing }, options) => {
        if (existing) {
          return { record: existing, deduplicated: true }
        }

        try {
          const comment = await addLinearIssueCommentForAgent(
            target.issue.id,
            params.body,
            target.workspaceId,
            {
              id: writeId,
              parentId,
              ...options
            }
          )

          return { record: comment, deduplicated: false }
        } catch (error) {
          if (error instanceof LinearWriteFailure && error.kind === 'duplicate_id') {
            const comment = await refetchLinearCommentAfterDuplicate(
              writeId,
              target.issue.id,
              parentId,
              target.workspaceId,
              () =>
                linearCreateStyleUnconfirmed('comment', writeId, target, {
                  parentId,
                  bodyRequired: true
                }),
              options.signal
            )

            return { record: comment, deduplicated: true }
          }
          throw error
        }
      },
      ({ target, parentId }, cause) =>
        linearCreateStyleUnconfirmed('comment', writeId, target, {
          parentId,
          bodyRequired: true,
          cause
        }),
      cancellation
    )
    void this.notifyLinearLinkedIssueUpdated(target.workspaceId, target.issue.identifier)
    return linearCommentResult(
      result.record,
      target,
      params.body.length,
      writeId,
      result.deduplicated
    )
  }

  async linearIssueAttachLink(
    params: LinearAttachRequest,
    cancellation?: AbortSignal
  ): Promise<LinearAgentResults.LinearAttachResult> {
    const url = parseLinearAttachmentUrl(params.url)
    const writeId = params.writeId ?? randomUUID()
    const title = params.title?.trim() || defaultLinearAttachmentTitle(url)
    const {
      owner: { target },
      result
    } = await runLinearWriteAction(
      async (signal) => {
        const target = await this.resolveLinearAgentWriteTarget(params, signal)
        const existing =
          params.writeId !== undefined
            ? await getMatchingLinearAttachmentWrite(
                writeId,
                target.issue.id,
                target.workspaceId,
                true,
                signal
              )
            : null
        return { target, existing }
      },
      async ({ target, existing }, options) => {
        if (existing) {
          return { record: existing, deduplicated: true }
        }
        try {
          const attachment = await createLinearIssueAttachment(
            target.issue.id,
            { id: writeId, title, url: url.toString() },
            target.workspaceId,
            options
          )

          return { record: attachment, deduplicated: false }
        } catch (error) {
          if (error instanceof LinearWriteFailure && error.kind === 'duplicate_id') {
            const attachment = await refetchLinearAttachmentAfterDuplicate(
              writeId,
              target.issue.id,
              target.workspaceId,
              () =>
                linearCreateStyleUnconfirmed('attach', writeId, target, {
                  title,
                  url: url.toString()
                }),
              options.signal
            )

            return { record: attachment, deduplicated: true }
          }
          throw error
        }
      },
      ({ target }, cause) =>
        linearCreateStyleUnconfirmed('attach', writeId, target, {
          title,
          url: url.toString(),
          cause
        }),
      cancellation
    )
    void this.notifyLinearLinkedIssueUpdated(target.workspaceId, target.issue.identifier)
    return linearAttachResult(result.record, target, writeId, result.deduplicated)
  }

  async linearCommentEdit(
    params: LinearCommentEditRequest,
    signal?: AbortSignal
  ): Promise<LinearCommentEditResult> {
    if (params.body.length > LINEAR_WRITE_BODY_CAP) {
      throw linearError('linear_body_too_large', 'Linear comment body is too large.')
    }
    const {
      owner: { comment, workspaceId },
      result: edited
    } = await runLinearWriteAction(
      (discoverySignal) => resolveLinearAgentComment(params, discoverySignal),
      (owner, options) =>
        updateLinearIssueCommentForAgent(owner.comment.id, params.body, owner.workspaceId, options),
      (owner) => linearCommentChangeUnconfirmed('edit', owner.comment, owner.workspaceId),
      signal,
      (error) => mapLinearCommentWriteFailure(error)
    )
    void this.notifyLinearLinkedIssueUpdated(workspaceId, comment.issue.identifier)
    return {
      comment: { id: edited.id, url: edited.url, parentId: edited.parentId },
      issue: linearWriteIssueRef(comment.issue),
      meta: { workspaceId, bodyChars: params.body.length }
    }
  }

  async linearCommentDelete(
    params: LinearCommentDeleteRequest,
    signal?: AbortSignal
  ): Promise<LinearCommentDeleteResult> {
    const {
      owner: { comment, workspaceId }
    } = await runLinearWriteAction(
      (discoverySignal) => resolveLinearAgentComment(params, discoverySignal),
      (owner, options) =>
        deleteLinearIssueCommentForAgent(owner.comment.id, owner.workspaceId, options),
      (owner) => linearCommentChangeUnconfirmed('delete', owner.comment, owner.workspaceId),
      signal,
      (error) => mapLinearCommentWriteFailure(error)
    )
    void this.notifyLinearLinkedIssueUpdated(workspaceId, comment.issue.identifier)
    return {
      comment: { id: comment.id, parentId: comment.parentId },
      issue: linearWriteIssueRef(comment.issue),
      meta: { workspaceId }
    }
  }
}

function parseLinearAttachmentUrl(value: string): URL {
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url
    }
  } catch {
    // Fall through to the stable agent-facing error below.
  }
  throw linearError('linear_invalid_url', 'Attachment URL must be an absolute http(s) URL.')
}

function defaultLinearAttachmentTitle(url: URL): string {
  const tail = url.pathname.split('/').findLast(Boolean)
  return tail ? `${url.host}/${tail}` : url.host
}

function mapLinearCommentWriteFailure(error: LinearWriteFailure): LinearAgentAccessError {
  return linearError(
    error.kind === 'network' ? 'linear_network_error' : 'linear_write_failed',
    'Linear could not complete the comment change. Retry after checking the comment.'
  )
}

function linearCommentChangeUnconfirmed(
  verb: 'edit' | 'delete',
  comment: LinearAgentComment,
  workspaceId: string,
  cause?: string
): LinearAgentAccessError {
  const issue = comment.issue.identifier
  const readBack = `orca linear issue ${issue} --comments --workspace ${workspaceId} --json`
  return linearError(
    'linear_write_unconfirmed',
    `Linear may have applied the comment ${verb}, but Orca could not confirm it.`,
    {
      workspaceId,
      issueIdentifier: comment.issue.identifier,
      nextSteps: [
        `Run \`${readBack}\` and rerun the ${verb} only if comment ${comment.id} ${
          verb === 'edit' ? 'still has its old body' : 'is still listed'
        }.`
      ],
      ...(cause ? { cause } : {})
    }
  )
}
