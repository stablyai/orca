import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { unsupportedItemFieldsFromErrors } from './project-error-classification'
import { normalizeFieldValue } from './project-view-field-normalization'
import { fetchAllItems } from './project-view-items'
import { fieldValuesSelection } from './project-view-query-fragments'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))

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

it('omits only the issue-field selection when the schema lacks issue field types', () => {
  expect(
    unsupportedItemFieldsFromErrors(
      [{ extensions: { code: 'undefinedType', typeName: 'IssueFieldDateValue' } }],
      ''
    )
  ).toEqual(['issueFields'])
})

it('selects no options or iteration configuration on issue fields, which GitHub fails on', () => {
  const issueFieldBlock = fieldValuesSelection(false, true).split('ProjectV2ItemIssueFieldValue')[1]
  expect(issueFieldBlock).toContain('ProjectV2FieldCommon { id name dataType }')
  expect(issueFieldBlock).not.toMatch(/FieldConfig|options|configuration/)
})

it('retries each load without issue fields when GitHub fails the query opaquely', async () => {
  const sentIssueFields: boolean[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const query = args.find((arg) => arg.startsWith('query=')) ?? ''
    const withIssueFields = query.includes('ProjectV2ItemIssueFieldValue')
    sentIssueFields.push(withIssueFields)
    if (withIssueFields) {
      const message = 'Something went wrong while executing your query. Please include `X`.'
      throw Object.assign(new Error('exit 1'), {
        stdout: JSON.stringify({ data: null, errors: [{ message }] }),
        stderr: `gh: ${message}`
      })
    }
    const item = {
      id: 'PVTI_1',
      type: 'ISSUE',
      content: { __typename: 'Issue', id: 'I_1', number: 1, title: 'Task' },
      fieldValues: { pageInfo: { hasNextPage: false }, nodes: [] }
    }
    const items = { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [item] }
    return {
      stdout: JSON.stringify({ data: { organization: { projectV2: { items } } } }),
      stderr: ''
    }
  })
  const load = () =>
    fetchAllItems({ owner: 'acme', ownerType: 'organization', projectNumber: 3, query: '' })

  await expect(load()).resolves.toMatchObject({ ok: true, totalCount: 1 })
  await expect(load()).resolves.toMatchObject({ ok: true, totalCount: 1 })
  // A possibly transient failure must not drop issue fields for later loads.
  expect(sentIssueFields).toEqual([true, false, true, false])
})
