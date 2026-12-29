import type { TaskPageGroups } from '../../task-page-groups'
import React, { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'

import { groupLinearIssues } from './task-page-linear-issue-grouping'

import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearDisplayProperty } from '../../../../../../shared/linear/issue-view-resume-state'

export function useTaskPageLinearListPresentation(
  groups: Pick<TaskPageGroups, 'linearView' | 'linearTeamPicker' | 'linearListPage'>
) {
  const t = useTranslate()
  const { linearDisplayProperties, linearGroupBy, linearOrderBy, linearTeamPropertyTouched } =
    groups.linearView
  const { linearTeamOptions, linearTeamSelection } = groups.linearTeamPicker
  const { pagedLinearIssues } = groups.linearListPage
  const selectedLinearTeamForExternalLink = useMemo(() => {
    if (linearTeamSelection.size !== 1) {
      return null
    }
    const [teamId] = linearTeamSelection
    return linearTeamOptions.find((team) => team.id === teamId && team.url) ?? null
  }, [linearTeamOptions, linearTeamSelection])
  const effectiveLinearDisplayProperties = useMemo(() => {
    const next = new Set(linearDisplayProperties)
    const groupedProperty =
      linearGroupBy === 'status'
        ? 'state'
        : linearGroupBy === 'assignee' || linearGroupBy === 'priority' || linearGroupBy === 'team'
          ? linearGroupBy
          : null
    if (groupedProperty) {
      next.delete(groupedProperty)
    }

    // Why: a Team column repeats the same value when one team is selected; keep it hidden until the user opts back in.
    if (linearTeamSelection.size <= 1 && !linearTeamPropertyTouched) {
      next.delete('team')
    } else if (linearTeamSelection.size > 1 && !linearTeamPropertyTouched) {
      next.add('team')
    }
    return next
  }, [linearDisplayProperties, linearGroupBy, linearTeamPropertyTouched, linearTeamSelection.size])
  const linearIssueGridTemplate = useMemo(
    () => getLinearIssueGridTemplate(effectiveLinearDisplayProperties),
    [effectiveLinearDisplayProperties]
  )
  const linearIssueGridStyle = useMemo(
    () =>
      ({
        '--linear-grid-template': linearIssueGridTemplate
      }) as React.CSSProperties,
    [linearIssueGridTemplate]
  )
  const linearIssueSections = useMemo(
    () => groupLinearIssues(pagedLinearIssues, linearGroupBy, linearOrderBy, t),
    [pagedLinearIssues, linearGroupBy, linearOrderBy, t]
  )
  const linearIssueListRows = useMemo<LinearIssueListRow[]>(
    () =>
      linearIssueSections.flatMap((section) => {
        const issueRows = section.issues.map((issue) => ({
          type: 'issue' as const,
          issue
        }))
        if (linearGroupBy === 'none') {
          return issueRows
        }
        return [
          {
            type: 'section' as const,
            key: section.key,
            label: section.label,
            count: section.issues.length
          },
          ...issueRows
        ]
      }),
    [linearGroupBy, linearIssueSections]
  )
  return {
    selectedLinearTeamForExternalLink,
    effectiveLinearDisplayProperties,
    linearIssueGridStyle,
    linearIssueListRows
  }
}

export type LinearIssueListRow =
  | {
      type: 'section'
      key: string
      label: string
      count: number
    }
  | {
      type: 'issue'
      issue: LinearIssue
    }

export function getLinearIssueGridTemplate(
  visibleProperties: ReadonlySet<LinearDisplayProperty>
): string {
  const columns = ['88px', 'minmax(240px,1.55fr)']
  if (visibleProperties.has('labels')) {
    columns.push('minmax(132px,0.9fr)')
  }
  if (visibleProperties.has('project')) {
    columns.push('minmax(132px,0.7fr)')
  }
  if (visibleProperties.has('team')) {
    // Why: without Labels, Team makes up for the wider fixed columns so the table still fits.
    columns.push(visibleProperties.has('labels') ? 'minmax(172px,0.9fr)' : 'minmax(136px,0.9fr)')
  }
  if (visibleProperties.has('state')) {
    columns.push('138px')
  }
  if (visibleProperties.has('assignee')) {
    columns.push('80px')
  }
  if (visibleProperties.has('updated')) {
    columns.push('96px')
  }
  // Why: Workspaces is icon-only (open vs start); only its title needs this much.
  columns.push('100px')
  return columns.join(' ')
}
