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
  switch (value?.kind) {
    case 'single-select':
      return value.name
    case 'iteration':
      return value.title
    case 'text':
      return value.text
    case 'number':
      return String(value.number)
    case 'date':
      return value.date
    case 'labels':
      return value.labels.map((label) => label.name).join(', ')
    case 'users':
      return value.users.map((user) => user.login).join(', ')
    case undefined:
      return ''
  }
}

function projectFieldLabel(t: Translate, row: GitHubProjectRow, field: GitHubProjectField): string {
  const contentValue = projectContentField(row.content, field.dataType)
  if (contentValue !== undefined) {
    if (!contentValue) {
      return ''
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
  switch (field.dataType) {
    case 'ASSIGNEES':
      return row.content.assignees.map((user) => user.login).join(', ')
    case 'LABELS':
      return row.content.labels.map((label) => label.name).join(', ')
    case 'ISSUE_TYPE':
      return row.content.issueType?.name ?? ''
    default:
      return projectFieldValueLabel(row, field)
  }
}

/** What a row says of `fields` in its one grey line, without the empty ones. */
export function projectRowFieldLine(
  t: Translate,
  row: GitHubProjectRow,
  fields: readonly GitHubProjectField[]
): string {
  return fields
    .map((field) => projectFieldLabel(t, row, field))
    .filter(Boolean)
    .join(' · ')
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

/** When an iteration runs, beside its heading. */
export function projectGroupDates(
  t: Translate,
  { iteration }: ProjectGroup,
  intlLocale: string
): string | undefined {
  const start = new Date(`${iteration?.startDate}T00:00:00Z`)
  if (!iteration || Number.isNaN(start.getTime())) {
    return undefined
  }
  const end = new Date(start)
  end.setUTCDate(end.getUTCDate() + iteration.duration - 1)
  const day = new Intl.DateTimeFormat(intlLocale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
  return [
    isIterationCurrent(iteration) ? t('tasks.githubProjectList.currentIteration', 'Current') : '',
    `${day.format(start)} – ${day.format(end)}`
  ]
    .filter(Boolean)
    .join(' · ')
}
