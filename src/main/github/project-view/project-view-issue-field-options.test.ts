import { expect, it } from 'vitest'
import { groupRowsByField, sortRows } from '../../../shared/github/projects/project-group-sort'
import { projectRelationsTableFixture } from '../../../shared/github/projects/project-relations.test-fixture'
import { normalizeField, normalizeFieldValue } from './project-view-field-normalization'
import { fillIssueFieldOptions, parseIssueFieldOptions } from './project-view-issue-field-options'

const PRIORITY = { id: 'PVTSSF_priority', name: 'Priority' }

function orderByPriority(projectOptions: { id: string; name: string }[]) {
  const priority = normalizeField({
    ...PRIORITY,
    __typename: 'ProjectV2SingleSelectField',
    dataType: 'SINGLE_SELECT',
    options: projectOptions
  })
  if (!priority) {
    throw new Error('Priority field did not normalize')
  }
  const linkedOptions = parseIssueFieldOptions(
    projectOptions.length > 0
      ? []
      : [
          null,
          { id: 'PVTSSF_status', isIssueField: false, issueField: null },
          {
            id: PRIORITY.id,
            isIssueField: true,
            issueField: {
              options: [
                { id: 'IFSSO_low', name: 'Low', priority: 4 },
                { id: 'IFSSO_urgent', name: 'Urgent', priority: 1 },
                { id: 'IFSSO_medium', name: 'Medium', priority: 3 },
                { id: 'IFSSO_high', name: 'High', priority: 2 }
              ]
            }
          }
        ]
  )
  const fixture = projectRelationsTableFixture()
  const [template] = fixture.rows
  const rows = ['Low', 'Urgent', 'High', 'Medium', 'Urgent'].map((name, position) => {
    const value = normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: PRIORITY,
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
    return { ...template, id: name, position, fieldValuesByFieldId: { [PRIORITY.id]: value } }
  })
  const view = fillIssueFieldOptions(
    {
      ...fixture.selectedView,
      fields: [priority],
      groupByFields: [priority],
      sortByFields: [{ direction: 'DESC', field: priority }]
    },
    linkedOptions
  )
  const [groupField] = view.groupByFields
  return {
    groupField,
    sorted: sortRows({ ...fixture, selectedView: view, rows }, rows).map((row) => row.id),
    groups: groupRowsByField(groupField, rows).map((group) => group.label)
  }
}

it('orders rows by an issue-field single select whether GitHub omits its options or renumbers them', () => {
  const expected = {
    sorted: ['Low', 'Medium', 'High', 'Urgent', 'Urgent'],
    groups: ['Urgent', 'High', 'Medium', 'Low']
  }

  const omitted = orderByPriority([])
  expect(omitted).toMatchObject(expected)
  // IFSSO_ ids are not updateProjectV2ItemFieldValue targets, so write surfaces must stay empty.
  expect(omitted.groupField).toMatchObject({ options: [] })

  expect(
    orderByPriority([
      { id: 'project-urgent', name: 'Urgent' },
      { id: 'project-high', name: 'High' },
      { id: 'project-medium', name: 'Medium' },
      { id: 'project-low', name: 'Low' }
    ])
  ).toMatchObject(expected)
})
