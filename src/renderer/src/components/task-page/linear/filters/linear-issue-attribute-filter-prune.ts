import {
  canonicalizeLinearIssueAttributeFilter,
  type LinearIssueAttributeFilter
} from '../../../../../../shared/linear/issue-attribute-filter'
import type { LinearMember, LinearViewer } from '../../../../../../shared/linear/workspace-types'

export function resolveLinearViewerMember(
  viewer: LinearViewer | null,
  members: readonly LinearMember[]
): LinearMember | null {
  if (!viewer || members.length === 0) {
    return null
  }
  const viewerEmail = viewer.email?.trim().toLowerCase()
  const viewerName = viewer.displayName.trim().toLowerCase()
  if (viewerEmail) {
    const byEmail = members.find((m) => m.email?.trim().toLowerCase() === viewerEmail)
    if (byEmail) {
      return byEmail
    }
  }
  return (
    members.find(
      (m) =>
        m.displayName.trim().toLowerCase() === viewerName &&
        !(viewerEmail && m.email?.trim().toLowerCase())
    ) ?? null
  )
}

export function pruneLinearAttributeFilter(
  value: LinearIssueAttributeFilter,
  available: {
    stateIds: ReadonlySet<string> | null
    labelIds: ReadonlySet<string> | null
    memberIds: ReadonlySet<string> | null
  }
): LinearIssueAttributeFilter | null {
  const next: LinearIssueAttributeFilter = {
    ...value,
    stateIds: available.stateIds
      ? value.stateIds.filter((id) => available.stateIds?.has(id))
      : value.stateIds,
    labelIds: available.labelIds
      ? value.labelIds.filter((id) => available.labelIds?.has(id))
      : value.labelIds,
    assignee:
      available.memberIds &&
      value.assignee?.kind === 'user' &&
      !available.memberIds.has(value.assignee.id)
        ? null
        : value.assignee
  }
  const canonicalNext = canonicalizeLinearIssueAttributeFilter(next)
  const canonicalValue = canonicalizeLinearIssueAttributeFilter(value)
  return JSON.stringify(canonicalNext) !== JSON.stringify(canonicalValue) ? canonicalNext : null
}
