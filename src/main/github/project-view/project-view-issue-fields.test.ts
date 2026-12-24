import { expect, it } from 'vitest'
import { unsupportedItemFieldsFromErrors } from './project-error-classification'
import { normalizeFieldValue } from './project-view-field-normalization'
import { fieldValuesSelection } from './project-view-query-fragments'

it('decodes reported issue field values without confusing zero with an unset value', () => {
  const normalize = (value: Parameters<typeof normalizeFieldValue>[0]) =>
    normalizeFieldValue({ field: { id: 'issue-field', name: 'Issue field' }, ...value })
  const typename = 'ProjectV2ItemIssueFieldValue'
  expect(
    normalize({
      __typename: typename,
      issueFieldValue: { __typename: 'IssueFieldDateValue', date: '2026-01-15' }
    })
  ).toEqual({ kind: 'date', fieldId: 'issue-field', date: '2026-01-15', fieldName: 'Issue field' })
  expect(
    normalize({
      __typename: typename,
      issueFieldValue: {
        __typename: 'IssueFieldSingleSelectValue',
        optionId: 'opt-high',
        name: 'High',
        color: 'RED'
      }
    })
  ).toEqual({
    kind: 'single-select',
    fieldId: 'issue-field',
    optionId: 'opt-high',
    name: 'High',
    color: 'RED'
  })
  expect(
    normalize({
      __typename: typename,
      issueFieldValue: { __typename: 'IssueFieldTextValue', text: 'Needs QA' }
    })
  ).toEqual({ kind: 'text', fieldId: 'issue-field', text: 'Needs QA' })
  expect(
    normalize({
      __typename: typename,
      issueFieldValue: { __typename: 'IssueFieldNumberValue', number: 3.5 }
    })
  ).toEqual({ kind: 'number', fieldId: 'issue-field', number: 3.5 })
  expect(
    normalize({
      __typename: typename,
      issueFieldValue: { __typename: 'IssueFieldNumberValue', number: 0 }
    })
  ).toEqual({ kind: 'number', fieldId: 'issue-field', number: 0 })
  expect(normalize({ __typename: typename, issueFieldValue: null })).toBeNull()
})

it('selects issue-field identity without the project single-select option list', () => {
  const selection = fieldValuesSelection(false, true)
  const marker = '... on ProjectV2ItemIssueFieldValue {'
  const start = selection.indexOf(marker)
  expect(start).toBeGreaterThanOrEqual(0)
  const issueFieldSelection = selection.slice(start)
  expect(issueFieldSelection).not.toMatch(/\.\.\.FieldConfig|options/)
})

it('omits only the issue-field selection when the schema lacks issue field types', () => {
  expect(
    unsupportedItemFieldsFromErrors(
      [{ extensions: { code: 'undefinedType', typeName: 'IssueFieldDateValue' } }],
      ''
    )
  ).toEqual(['issueFields'])
})
