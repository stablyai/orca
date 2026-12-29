import { orderLinearStatusSections } from '../../../../../../shared/linear/status-section-order'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import {
  linearColumnSort,
  type LinearOrderBy,
  type LinearGroupBy
} from '../../../../../../shared/linear/issue-view-resume-state'
import { getLinearPriorityLabel } from '../../task-page-localized-options'
import { translate } from '../../../../i18n/i18n'
import { compareNumericLocaleText } from '../../../../../../shared/i18n/locale-text-collators'
import type { Translate } from '../../../../i18n/use-translate'

export type LinearGroupSection = {
  key: string
  label: string
  issues: LinearIssue[]
}

export function getLinearPriorityRank(priority: number): number {
  return priority === 0 ? 5 : priority
}

function compareLabels(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const result = compareNumericLocaleText(a[i], b[i])
    if (result) {
      return result
    }
  }
  return a.length - b.length
}

function compareDates(a: LinearIssue, b: LinearIssue, direction: number): number {
  const first = Date.parse(a.updatedAt)
  const second = Date.parse(b.updatedAt)
  if (!Number.isFinite(first) || !Number.isFinite(second)) {
    return Number(!Number.isFinite(first)) - Number(!Number.isFinite(second))
  }
  return (first - second) * direction
}

export function orderLinearIssues(issues: LinearIssue[], orderBy: LinearOrderBy): LinearIssue[] {
  const sort = linearColumnSort(orderBy)
  const direction = sort?.direction === 'asc' ? 1 : -1
  return [...issues].sort((a, b) => {
    if (!sort) {
      return (
        getLinearPriorityRank(a.priority) - getLinearPriorityRank(b.priority) ||
        compareDates(a, b, -1)
      )
    }
    if (sort.field === 'updated') {
      return compareDates(a, b, direction)
    }
    if (sort.field === 'labels') {
      // Match display order, including the labels behind the overflow count.
      if (!a.labels.length || !b.labels.length) {
        return Number(!a.labels.length) - Number(!b.labels.length)
      }
      return direction * compareLabels(a.labels, b.labels)
    }
    const field = sort.field
    const text = (row: LinearIssue) => {
      if (field === 'assignee') {
        return row.assignee?.displayName
      }
      if (field === 'team' || field === 'state') {
        return row[field].name
      }
      return row[field]
    }
    const first = text(a)?.trim()
    const second = text(b)?.trim()
    if (!first || !second) {
      return Number(!first) - Number(!second)
    }
    return direction * compareNumericLocaleText(first, second)
  })
}

export function getLinearIssueGroup(
  issue: LinearIssue,
  groupBy: LinearGroupBy,
  t: Translate = translate
): {
  key: string
  label: string
} {
  if (groupBy === 'status') {
    return {
      key: `status:${issue.state.name}`,
      label: issue.state.name
    }
  }
  if (groupBy === 'assignee') {
    return {
      key: `assignee:${issue.assignee?.id ?? 'unassigned'}`,
      label:
        issue.assignee?.displayName ?? t('auto.components.TaskPage.groupUnassigned', 'Unassigned')
    }
  }
  if (groupBy === 'priority') {
    return {
      key: `priority:${issue.priority}`,
      label: getLinearPriorityLabel(issue.priority)
    }
  }
  if (groupBy === 'team') {
    return {
      key: `team:${issue.team.id}`,
      label: issue.team.name
    }
  }
  return {
    key: 'all',
    label: t('auto.components.TaskPage.dfc0c79bd8', 'Issues')
  }
}

export function groupLinearIssues(
  issues: LinearIssue[],
  groupBy: LinearGroupBy,
  orderBy: LinearOrderBy,
  t: Translate = translate
): LinearGroupSection[] {
  const sorted = orderLinearIssues(issues, orderBy)
  if (groupBy === 'none') {
    return [
      {
        key: 'all',
        label: t('auto.components.TaskPage.dfc0c79bd8', 'Issues'),
        issues: sorted
      }
    ]
  }
  const sections = new Map<string, LinearGroupSection>()
  for (const issue of sorted) {
    const group = getLinearIssueGroup(issue, groupBy, t)
    const section = sections.get(group.key)
    if (section) {
      section.issues.push(issue)
    } else {
      sections.set(group.key, {
        key: group.key,
        label: group.label,
        issues: [issue]
      })
    }
  }
  const groups = [...sections.values()]
  if (groupBy === 'priority') {
    return groups.sort(
      (a, b) =>
        getLinearPriorityRank(a.issues[0].priority) - getLinearPriorityRank(b.issues[0].priority)
    )
  }
  return groupBy === 'status' ? orderLinearStatusSections(groups) : groups
}
