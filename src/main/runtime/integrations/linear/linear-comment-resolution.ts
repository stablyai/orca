import {
  getCommentByUuidForAgent as getLinearCommentByUuidForAgent,
  getIssueCommentThreadRoot as getLinearIssueCommentThreadRoot
} from '../../../linear/issues/linear-issue-lookups'
import { isLinearUuid } from '../../../../shared/linear/uuid'
import {
  linearError,
  LinearAgentAccessError
} from '../../../linear/issues/context/linear-access-errors'
import type { LinearCommentDeleteRequest } from '../../../../shared/linear/agent-access'
import { requireConnectedWorkspaces } from '../../../linear/issues/context/linear-connected-workspaces'
import { resolveWorkspaceSelector } from '../../../linear/issues/context/workspace-selector-resolution'
import { mapLinearReadFailure } from './linear-read-failure'

export type LinearAgentComment = NonNullable<
  Awaited<ReturnType<typeof getLinearCommentByUuidForAgent>>
>

// A UUID has one owner; unrelated unavailable workspaces must not delay its mutation.
export async function resolveLinearAgentComment(
  params: LinearCommentDeleteRequest,
  signal: AbortSignal
): Promise<{ comment: LinearAgentComment; workspaceId: string }> {
  if (!isLinearUuid(params.commentId)) {
    throw linearCommentNotFound(params.commentId)
  }
  const workspaces = await requireConnectedWorkspaces()
  const selected = resolveWorkspaceSelector(params, workspaces)
  const missing = linearCommentNotFound(params.commentId)
  try {
    return await Promise.any(
      (selected ? [selected] : workspaces).map(async (workspace) => {
        const comment = await getLinearCommentByUuidForAgent(params.commentId, workspace.id, signal)
        if (!comment) {
          throw missing
        }
        return { comment, workspaceId: workspace.id }
      })
    )
  } catch (error) {
    if (!(error instanceof AggregateError)) {
      throw error
    }
    const failures: unknown[] = error.errors.filter((reason: unknown) => reason !== missing)
    if (failures.length > 0) {
      throw mapLinearReadFailure(failures[0])
    }
    throw missing
  }
}

export async function resolveLinearCommentParentId(
  issueId: string,
  commentId: string,
  workspaceId: string,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  try {
    const root = await getLinearIssueCommentThreadRoot(issueId, commentId, workspaceId, signal)
    if (!root) {
      throw linearError(
        'linear_invalid_parent',
        'The reply target is not a comment on this issue.',
        {
          nextSteps: ['Run `orca linear issue <id> --comments --json` to list valid comment ids.']
        }
      )
    }
    return root.id
  } catch (error) {
    if (error instanceof LinearAgentAccessError) {
      throw error
    }
    throw mapLinearReadFailure(error)
  }
}

function linearCommentNotFound(commentId: string): LinearAgentAccessError {
  return linearError(
    'linear_comment_not_found',
    `No Linear issue comment ${commentId} was found.`,
    {
      nextSteps: ['Run `orca linear issue <id> --comments --json` and pass a comment `id` from it.']
    }
  )
}
