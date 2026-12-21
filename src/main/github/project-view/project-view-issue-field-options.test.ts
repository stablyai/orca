import { expect, it } from 'vitest'
import { buildBoardColumns } from '../../../shared/github/projects/project-board-columns'
import { groupRowsByField, sortRows } from '../../../shared/github/projects/project-group-sort'
import { projectRelationsTableFixture } from '../../../shared/github/projects/project-relations.test-fixture'
import type { GitHubProjectField } from '../../../shared/github/projects/project-types'
import { normalizeField, normalizeFieldValue } from './project-view-field-normalization'
import { fillIssueFieldOptions, parseIssueFieldOptions } from './project-view-issue-field-options'

it('orders rows by an issue-field single select whose project options are empty', () => {
  const priority = normalizeField({
    __typename: 'ProjectV2SingleSelectField',
    id: 'PVTSSF_priority',
    name: 'Priority',
    dataType: 'SINGLE_SELECT',
    options: []
  })
  if (!priority) {
    throw new Error('Priority field did not normalize')
  }
  const issueFieldOptions = parseIssueFieldOptions({
    issueFields: {
      nodes: [
        { __typename: 'IssueFieldDate', name: 'Target date' },
        {
          __typename: 'IssueFieldSingleSelect',
          name: 'Priority',
          options: [
            { id: 'IFSSO_low', name: 'Low', color: 'GREEN', priority: 4 },
            { id: 'IFSSO_urgent', name: 'Urgent', color: 'PINK', priority: 1 },
            { id: 'IFSSO_medium', name: 'Medium', color: 'YELLOW', priority: 3 },
            { id: 'IFSSO_high', name: 'High', color: 'RED', priority: 2 }
          ]
        }
      ]
    }
  })
  const fixture = projectRelationsTableFixture()
  const [template] = fixture.rows
  const rows = ['Low', 'Urgent', 'High', 'Medium', 'Urgent'].map((name, position) => {
    const value = normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: { id: priority.id, name: priority.name },
      issueFieldValue: {
        __typename: 'IssueFieldSingleSelectValue',
        optionId: `IFSSO_${name.toLowerCase()}`,
        name,
        color: ''
      }
    })
    if (!value) {
      throw new Error('Priority value did not normalize')
    }
    return {
      ...template,
      id: `row-${position}`,
      position,
      fieldValuesByFieldId: { [priority.id]: value }
    }
  })
  const view = fillIssueFieldOptions(
    {
      ...fixture.selectedView,
      fields: [priority],
      groupByFields: [priority],
      sortByFields: [{ direction: 'DESC', field: priority }]
    },
    issueFieldOptions
  )
  const names = (field: GitHubProjectField, rowsInOrder: typeof rows) =>
    rowsInOrder.map((row) => {
      const value = row.fieldValuesByFieldId[field.id]
      return value?.kind === 'single-select' ? value.name : null
    })

  expect(names(priority, sortRows({ ...fixture, selectedView: view, rows }, rows))).toEqual([
    'Low',
    'Medium',
    'High',
    'Urgent',
    'Urgent'
  ])
  expect(groupRowsByField(view.groupByFields[0], rows).map((group) => group.label)).toEqual([
    'Urgent',
    'High',
    'Medium',
    'Low'
  ])
  // Issue-field option ids are not project item write targets; only the clear bucket accepts drops.
  expect(buildBoardColumns(view.groupByFields[0], rows).map((column) => column.dropValue)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    null
  ])
})
