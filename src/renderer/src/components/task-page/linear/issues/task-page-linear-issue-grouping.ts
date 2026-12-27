import { orderLinearStatusSections } from '../../../../../../shared/linear/status-section-order'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type {
  LinearOrderBy,
  LinearGroupBy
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

export function compareLinearIssues(
  a: LinearIssue,
  b: LinearIssue,
  orderBy: LinearOrderBy
): number {
  if (orderBy === 'updated') {
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  }
  if (orderBy === 'identifier') {
    return compareNumericLocaleText(a.identifier, b.identifier)
  }
  const priorityDelta = getLinearPriorityRank(a.priority) - getLinearPriorityRank(b.priority)
  if (priorityDelta !== 0) {
    return priorityDelta
  }
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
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

type GroupHeading = Pick<LinearGroupSection, 'key' | 'label'>

function issueHeadings(
  issue: LinearIssue,
  groupBy: LinearGroupBy,
  showWorkspace: boolean,
  t: Translate
): GroupHeading[] {
  const heading = (id: string | null, label: string): GroupHeading => ({
    key: JSON.stringify([groupBy, issue.workspaceId, id]),
    label: showWorkspace && issue.workspaceName ? `${issue.workspaceName} / ${label}` : label
  })
  if (groupBy === 'project') {
    return [
      heading(
        issue.project?.id ?? null,
        issue.project?.name ?? t('taskProviders.linearNoProject', 'No project')
      )
    ]
  }
  if (groupBy === 'cycle') {
    if (issue.cycle === undefined) {
      return [
        heading('unavailable', t('taskProviders.linearCycleUnavailable', 'Cycle unavailable'))
      ]
    }
    if (!issue.cycle) {
      return [heading(null, t('taskProviders.linearNoCycle', 'No cycle'))]
    }
    const name =
      issue.cycle.name?.trim() ||
      t('taskProviders.linearCycleNumber', 'Cycle {{number}}', { number: issue.cycle.number })
    return [heading(issue.cycle.id, `${issue.team.key || issue.team.name} · ${name}`)]
  }
  if (groupBy === 'label') {
    if (!issue.labels.length) {
      return [heading(null, t('auto.components.TaskPage.af9e877f30', 'No labels'))]
    }
    // Full labelIds are for updates. They need not follow the order of the display connection.
    const names = new Map(
      issue.labels.map((name, index) => [issue.labelNodeIds?.[index] ?? name, name])
    )
    return Array.from(names, ([id, name]) => heading(id, name))
  }
  return [getLinearIssueGroup(issue, groupBy, t)]
}

export function groupLinearIssues(
  issues: LinearIssue[],
  groupBy: LinearGroupBy,
  orderBy: LinearOrderBy,
  t: Translate = translate
): LinearGroupSection[] {
  const sorted = [...issues].sort((a, b) => compareLinearIssues(a, b, orderBy))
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
  const showWorkspace = sorted.some((issue) => issue.workspaceId !== sorted[0]?.workspaceId)
  for (const issue of sorted) {
    for (const group of issueHeadings(issue, groupBy, showWorkspace, t)) {
      const section = sections.get(group.key)
      if (section) {
        section.issues.push(issue)
      } else {
        sections.set(group.key, { ...group, issues: [issue] })
      }
    }
  }
  const groups = [...sections.values()]
  return groupBy === 'status' ? orderLinearStatusSections(groups) : groups
}
