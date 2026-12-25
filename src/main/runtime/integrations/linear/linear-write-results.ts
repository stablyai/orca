import type {
  getCommentByUuidForAgent as getLinearCommentByUuidForAgent,
  getAttachmentByUuidForAgent as getLinearAttachmentByUuidForAgent,
  getIssueByUuidForAgent as getLinearIssueByUuidForAgent
} from '../../../linear/issues/linear-issue-lookups'
import type {
  LinearCreateResult,
  LinearAttachResult,
  LinearCommentAddResult
} from '../../../../shared/linear/agent-result-types'
import type { LinearAgentWriteTarget } from './linear-agent-write-target'

export function linearWriteIssueRef(issue: { id: string; identifier: string; url: string }): {
  id: string
  identifier: string
  url: string
} {
  return { id: issue.id, identifier: issue.identifier, url: issue.url }
}

export function linearCommentResult(
  comment: NonNullable<Awaited<ReturnType<typeof getLinearCommentByUuidForAgent>>>,
  target: LinearAgentWriteTarget,
  bodyChars: number,
  writeId: string,
  deduplicated: boolean
): LinearCommentAddResult {
  return {
    comment: { id: comment.id, url: comment.url, parentId: comment.parentId },
    issue: linearWriteIssueRef(target.issue),
    meta: { workspaceId: target.workspaceId, bodyChars, writeId, deduplicated }
  }
}

export function linearAttachResult(
  attachment: NonNullable<Awaited<ReturnType<typeof getLinearAttachmentByUuidForAgent>>>,
  target: LinearAgentWriteTarget,
  writeId: string,
  deduplicated: boolean
): LinearAttachResult {
  return {
    attachment: { id: attachment.id, title: attachment.title, url: attachment.url },
    issue: linearWriteIssueRef(target.issue),
    meta: { workspaceId: target.workspaceId, writeId, deduplicated }
  }
}

export function linearCreateResult(
  issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  workspaceId: string,
  writeId: string,
  deduplicated: boolean
): LinearCreateResult {
  return {
    issue,
    meta: { workspaceId, writeId, deduplicated }
  }
}
