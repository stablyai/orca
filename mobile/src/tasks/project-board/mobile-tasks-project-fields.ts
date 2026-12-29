import {
  projectContentField,
  projectContentFieldLabel
} from '../../../../src/shared/github/projects/project-content-field'
import type { Translate } from '../../i18n/mobile-i18n'
import type { GitHubProjectTable as SharedGitHubProjectTable } from '../../../../src/shared/github/projects/project-types'
import {
  isIterationCurrent,
  type ProjectGroup
} from '../../../../src/shared/github/projects/project-group-sort'

import type { ProjectSortOverride } from '../task-list/mobile-tasks-options'
import type {
  GitHubProjectField,
  GitHubProjectRow,
  GitHubProjectTable
} from '../mobile-tasks-view-state-types'

function projectFieldValueLabel(row: GitHubProjectRow, field: GitHubProjectField): string {
  const value = row.fieldValuesByFieldId?.[field.id]
  if (!value) {
    return 'Empty'
  }
  if (value.kind === 'single-select') {
    return value.name
  }
  if (value.kind === 'iteration') {
    return value.title
  }
  if (value.kind === 'text') {
    return value.text || 'Empty'
  }
  if (value.kind === 'number') {
    return String(value.number)
  }
  if (value.kind === 'date') {
    return value.date
  }
  if (value.kind === 'labels') {
    return value.labels.map((label) => label.name).join(', ') || 'Empty'
  }
  if (value.kind === 'users') {
    return value.users.map((user) => user.login).join(', ') || 'Empty'
  }
  return 'Empty'
}

export function projectFieldDisplayLabel(
  t: Translate,
  row: GitHubProjectRow,
  field: GitHubProjectField
): string {
  const contentValue = projectContentField(row.content, field.dataType)
  if (contentValue !== undefined) {
    if (!contentValue) {
      return 'Empty'
    }
    const label = projectContentFieldLabel(contentValue)
    if (contentValue.kind !== 'linked') {
      return label
    }
    const overflow = contentValue.linked.totalCount - contentValue.linked.pullRequests.length
    return [
      label,
      overflow > 0
        ? t('tasks.githubProjectList.linkedPullRequestsOverflow', '+{{count}} more', {
            count: overflow
          })
        : ''
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (field.dataType === 'ASSIGNEES') {
    return row.content.assignees.map((user) => user.login).join(', ') || 'Empty'
  }
  if (field.dataType === 'LABELS') {
    return row.content.labels.map((label) => label.name).join(', ') || 'Empty'
  }
  if (field.dataType === 'ISSUE_TYPE') {
    return row.content.issueType?.name ?? 'Empty'
  }
  if (field.dataType === 'TITLE') {
    return row.content.title
  }
  return projectFieldValueLabel(row, field)
}

export function projectFieldColorValues(row: GitHubProjectRow, field: GitHubProjectField) {
  const contentValue = projectContentField(row.content, field.dataType)
  if (contentValue !== undefined) {
    return contentValue?.kind === 'issueType' ? [contentValue.issueType] : undefined
  }
  if (field.dataType === 'LABELS') {
    return row.content.labels
  }
  const value = row.fieldValuesByFieldId?.[field.id]
  if (value?.kind === 'single-select') {
    return [value]
  }
  return value?.kind === 'labels' ? value.labels : undefined
}

export function projectSummaryFields(table: GitHubProjectTable | null): GitHubProjectField[] {
  return (
    table?.selectedView.fields?.filter(
      (field) => field.dataType !== 'TITLE' && field.dataType !== 'REPOSITORY'
    ) ?? []
  )
}

export function projectFieldVisibilityKey(table: GitHubProjectTable | null): string | null {
  if (!table) {
    return null
  }
  // Scope visibility by project and view so colliding field ids cannot hide unrelated views.
  return `${table.project.id}:${table.selectedView.id}`
}

export function normalizeProjectTableForMobileSort(
  table: GitHubProjectTable,
  rows: GitHubProjectRow[],
  sortOverride: ProjectSortOverride | null
): SharedGitHubProjectTable {
  const fields = table.selectedView.fields ?? []
  const overrideField = sortOverride
    ? fields.find((field) => field.id === sortOverride.fieldId)
    : undefined
  const normalizedRows = rows.map((row, index) => ({
    ...row,
    content: {
      ...row.content,
      stateReason: row.content.stateReason ?? null,
      parentIssue: row.content.parentIssue ?? null,
      issueType: row.content.issueType ?? null
    },
    fieldValuesByFieldId: row.fieldValuesByFieldId ?? {},
    position: row.position ?? index
  }))

  return {
    ...table,
    selectedView: {
      ...table.selectedView,
      fields,
      groupByFields: table.selectedView.groupByFields ?? [],
      sortByFields:
        sortOverride && overrideField
          ? [{ field: overrideField, direction: sortOverride.direction }]
          : (table.selectedView.sortByFields ?? [])
    },
    rows: normalizedRows,
    parentFieldDropped: table.parentFieldDropped === true
  } as unknown as SharedGitHubProjectTable
}

export function projectGroupMeta(t: Translate, group: ProjectGroup): string {
  const parts = [`${group.rows.length}`]
  if (group.iteration) {
    const endDate = new Date(`${group.iteration.startDate}T00:00:00Z`)
    if (!Number.isNaN(endDate.getTime())) {
      endDate.setUTCDate(endDate.getUTCDate() + group.iteration.duration - 1)
      parts.push(`${group.iteration.startDate} - ${endDate.toISOString().slice(0, 10)}`)
    }
    if (isIterationCurrent(group.iteration)) {
      parts.push(t('tasks.githubProjectList.currentIteration', 'Current'))
    }
  }
  return parts.join(' · ')
}
