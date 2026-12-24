import type { LinearIssueUpdate } from '../../../../shared/work-items/issue-mutation-types'
import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import { sameStringSet } from './linear-label-id-equality'

export async function linearIssueMatchesIntent(
  issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  fields: LinearIssueUpdate,
  descriptionKey: 'source' | 'markdown'
): Promise<boolean> {
  if (!linearSavedIssueFieldsMatchIntent(issue, fields)) {
    return false
  }
  const description = issue.description ?? ''
  if (fields.description === undefined || description === fields.description) {
    return true
  }
  // Why dynamic: keeps the Markdown parser off startup while every bundle (Electron, orcad) inlines it.
  const comparison = await import('./linear-issue-description-comparison')
  const keyOf =
    descriptionKey === 'source'
      ? comparison.linearIssueDescriptionSourceKey
      : comparison.linearIssueDescriptionMarkdownKey
  return keyOf(description) === keyOf(fields.description)
}

function linearSavedIssueFieldsMatchIntent(
  issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  fields: LinearIssueUpdate
): boolean {
  if (fields.title !== undefined && issue.title !== fields.title) {
    return false
  }
  if (fields.parentId !== undefined && (issue.parent?.id ?? null) !== fields.parentId) {
    return false
  }
  if (fields.stateId !== undefined && issue.state?.id !== fields.stateId) {
    return false
  }
  if (fields.assigneeId !== undefined && (issue.assignee?.id ?? null) !== fields.assigneeId) {
    return false
  }
  if (fields.priority !== undefined && issue.priority !== fields.priority) {
    return false
  }
  if (fields.estimate !== undefined && (issue.estimate ?? null) !== fields.estimate) {
    return false
  }
  if (fields.dueDate !== undefined && (issue.dueDate ?? null) !== fields.dueDate) {
    return false
  }
  if (fields.projectId !== undefined && (issue.project?.id ?? null) !== fields.projectId) {
    return false
  }
  const issueLabelIds = issue.labelIds ?? issue.labels?.map((label) => label.id) ?? []
  return fields.labelIds === undefined || sameStringSet(issueLabelIds, fields.labelIds)
}
