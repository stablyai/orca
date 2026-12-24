import {
  getCommentByUuidForAgent as getLinearCommentByUuidForAgent,
  getAttachmentByUuidForAgent as getLinearAttachmentByUuidForAgent,
  getIssueByUuidForAgent as getLinearIssueByUuidForAgent
} from '../../../linear/issues/linear-issue-lookups'
import {
  linearError,
  LinearAgentAccessError,
  sanitizeLinearErrorMessage
} from '../../../linear/issues/context/linear-access-errors'
import { sameStringSet } from './linear-label-id-equality'
import type { LinearCreateFieldIntent } from './linear-create-field-intent'
import { readLinearWriteLookup } from './linear-read-failure'

export async function getMatchingLinearCommentWrite(
  writeId: string,
  issueId: string,
  parentId: string | null,
  workspaceId: string,
  required: boolean,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof getLinearCommentByUuidForAgent>> | null> {
  signal?.throwIfAborted()
  const comment = await readLinearWriteLookup(() =>
    getLinearCommentByUuidForAgent(writeId, workspaceId, signal)
  )
  if (!comment) {
    return null
  }
  if (comment.issue.id === issueId && comment.parentId === parentId) {
    return comment
  }
  if (required) {
    throw linearError(
      'linear_invalid_write_id',
      'The write id belongs to a different comment target.'
    )
  }
  return null
}

export async function getMatchingLinearAttachmentWrite(
  writeId: string,
  issueId: string,
  workspaceId: string,
  required: boolean,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof getLinearAttachmentByUuidForAgent>> | null> {
  signal?.throwIfAborted()
  const attachment = await readLinearWriteLookup(() =>
    getLinearAttachmentByUuidForAgent(writeId, workspaceId, signal)
  )
  if (!attachment) {
    return null
  }
  if (attachment.issue.id === issueId) {
    return attachment
  }
  if (required) {
    throw linearError(
      'linear_invalid_write_id',
      'The write id belongs to a different attachment target.'
    )
  }
  return null
}

export async function getMatchingLinearCreatedIssue(
  writeId: string,
  teamId: string,
  parentId: string | null,
  workspaceId: string,
  required: boolean,
  intent: LinearCreateFieldIntent = {},
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>> | null> {
  signal?.throwIfAborted()
  const issue = await readLinearWriteLookup(() =>
    getLinearIssueByUuidForAgent(writeId, workspaceId, signal)
  )
  if (!issue) {
    return null
  }
  if (
    issue.team.id === teamId &&
    (issue.parent?.id ?? null) === parentId &&
    linearCreatedIssueMatchesIntent(issue, intent)
  ) {
    return issue
  }
  if (required) {
    throw linearError(
      'linear_invalid_write_id',
      'The write id belongs to a different issue target.'
    )
  }
  return null
}

export async function refetchLinearCommentAfterDuplicate(
  writeId: string,
  issueId: string,
  parentId: string | null,
  workspaceId: string,
  unconfirmed: (cause?: string) => LinearAgentAccessError,
  signal?: AbortSignal
): Promise<NonNullable<Awaited<ReturnType<typeof getLinearCommentByUuidForAgent>>>> {
  signal?.throwIfAborted()
  try {
    // Duplicate id may mean the original write landed; only the exact target relationship proves this retry.
    const comment = await getMatchingLinearCommentWrite(
      writeId,
      issueId,
      parentId,
      workspaceId,
      true,
      signal
    )
    if (comment) {
      return comment
    }
  } catch (error) {
    if (error instanceof LinearAgentAccessError && error.code === 'linear_invalid_write_id') {
      throw error
    }
    throw unconfirmed(
      error instanceof Error
        ? sanitizeLinearErrorMessage(error.message)
        : sanitizeLinearErrorMessage(String(error))
    )
  }
  throw unconfirmed()
}

export async function refetchLinearAttachmentAfterDuplicate(
  writeId: string,
  issueId: string,
  workspaceId: string,
  unconfirmed: (cause?: string) => LinearAgentAccessError,
  signal?: AbortSignal
): Promise<NonNullable<Awaited<ReturnType<typeof getLinearAttachmentByUuidForAgent>>>> {
  signal?.throwIfAborted()
  try {
    // Duplicate id may mean the original write landed; only the exact target relationship proves this retry.
    const attachment = await getMatchingLinearAttachmentWrite(
      writeId,
      issueId,
      workspaceId,
      true,
      signal
    )
    if (attachment) {
      return attachment
    }
  } catch (error) {
    if (error instanceof LinearAgentAccessError && error.code === 'linear_invalid_write_id') {
      throw error
    }
    throw unconfirmed(
      error instanceof Error
        ? sanitizeLinearErrorMessage(error.message)
        : sanitizeLinearErrorMessage(String(error))
    )
  }
  throw unconfirmed()
}

export async function refetchLinearIssueAfterDuplicate(
  writeId: string,
  teamId: string,
  parentId: string | null,
  workspaceId: string,
  intent: LinearCreateFieldIntent,
  unconfirmed: (cause?: string) => LinearAgentAccessError,
  signal?: AbortSignal
): Promise<NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>> {
  signal?.throwIfAborted()
  try {
    // Duplicate id may mean the original write landed; only the exact target relationship proves this retry.
    const issue = await getMatchingLinearCreatedIssue(
      writeId,
      teamId,
      parentId,
      workspaceId,
      true,
      intent,
      signal
    )
    if (issue) {
      return issue
    }
  } catch (error) {
    if (error instanceof LinearAgentAccessError && error.code === 'linear_invalid_write_id') {
      throw error
    }
    throw unconfirmed(
      error instanceof Error
        ? sanitizeLinearErrorMessage(error.message)
        : sanitizeLinearErrorMessage(String(error))
    )
  }
  throw unconfirmed()
}

export function linearCreatedIssueMatchesIntent(
  issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  intent: LinearCreateFieldIntent
): boolean {
  if (intent.stateId !== undefined && issue.state?.id !== intent.stateId) {
    return false
  }
  if (intent.assigneeId !== undefined && (issue.assignee?.id ?? null) !== intent.assigneeId) {
    return false
  }
  if (intent.priority !== undefined && issue.priority !== intent.priority) {
    return false
  }
  if (intent.estimate !== undefined && (issue.estimate ?? null) !== intent.estimate) {
    return false
  }
  if (intent.dueDate !== undefined && (issue.dueDate ?? null) !== intent.dueDate) {
    return false
  }
  if (intent.projectId !== undefined && (issue.project?.id ?? null) !== intent.projectId) {
    return false
  }
  const issueLabelIds = issue.labelIds ?? issue.labels?.map((label) => label.id) ?? []
  if (intent.labelIds !== undefined) {
    if (!intent.templateApplied) {
      return sameStringSet(issueLabelIds, intent.labelIds)
    }
    // Why: Linear merges template labels with manually supplied labels on create.
    const issueLabelSet = new Set(issueLabelIds)
    return intent.labelIds.every((id) => issueLabelSet.has(id))
  }
  return true
}
