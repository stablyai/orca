import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { unsupportedItemFieldsFromErrors } from './project-error-classification'
import { normalizeFieldValue } from './project-view-field-normalization'
import { getUnsupportedItemFields, ownerScopeKey } from './project-view-cache'
import { fetchAllItems } from './project-view-items'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../api/rate-limit', () => ({
  noteRepositoryRateLimitSpend: () => {},
  repositoryRateLimitGuard: () => ({ blocked: false })
}))

const PRIORITY_FIELD = {
  id: 'PVTSSF_priority',
  name: 'Priority',
  dataType: 'SINGLE_SELECT',
  options: [{ id: 'opt_p1', name: 'P1', color: 'ORANGE' }]
}

it('normalizes issue field date, number, text, and single-select values for table cells', () => {
  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: { id: 'PVTF_target', name: 'Target date', dataType: 'DATE' },
      issueFieldValue: { __typename: 'IssueFieldDateValue', date: '2026-04-15' }
    })
  ).toEqual({
    kind: 'date',
    fieldId: 'PVTF_target',
    date: '2026-04-15',
    fieldName: 'Target date'
  })

  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: { id: 'PVTF_effort', name: 'Effort', dataType: 'NUMBER' },
      issueFieldValue: { __typename: 'IssueFieldNumberValue', number: 5 }
    })
  ).toEqual({ kind: 'number', fieldId: 'PVTF_effort', number: 5 })

  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: { id: 'PVTF_note', name: 'Notes', dataType: 'TEXT' },
      issueFieldValue: { __typename: 'IssueFieldTextValue', text: 'ship the parser' }
    })
  ).toEqual({ kind: 'text', fieldId: 'PVTF_note', text: 'ship the parser' })

  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: PRIORITY_FIELD,
      issueFieldValue: {
        __typename: 'IssueFieldSingleSelectValue',
        name: 'P0',
        color: 'RED',
        optionId: 'opt_p0',
        value: 'P0'
      }
    })
  ).toEqual({
    kind: 'single-select',
    fieldId: 'PVTSSF_priority',
    optionId: 'opt_p0',
    name: 'P0',
    color: 'RED'
  })
})

it('resolves a null issue-field option id from the project field options, then value', () => {
  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: PRIORITY_FIELD,
      issueFieldValue: {
        __typename: 'IssueFieldSingleSelectValue',
        name: 'P1',
        color: 'ORANGE',
        optionId: null,
        value: 'P1'
      }
    })
  ).toEqual({
    kind: 'single-select',
    fieldId: 'PVTSSF_priority',
    optionId: 'opt_p1',
    name: 'P1',
    color: 'ORANGE'
  })

  expect(
    normalizeFieldValue({
      __typename: 'ProjectV2ItemIssueFieldValue',
      field: { id: 'PVTSSF_priority', name: 'Priority', dataType: 'SINGLE_SELECT' },
      issueFieldValue: {
        __typename: 'IssueFieldSingleSelectValue',
        name: 'P2',
        color: 'YELLOW',
        optionId: null,
        value: 'priority-p2'
      }
    })
  ).toEqual({
    kind: 'single-select',
    fieldId: 'PVTSSF_priority',
    optionId: 'priority-p2',
    name: 'P2',
    color: 'YELLOW'
  })
})

it('marks ProjectV2ItemIssueFieldValue schema rejections as unsupported issue field values', () => {
  expect(
    unsupportedItemFieldsFromErrors(
      [{ message: 'Unknown type "ProjectV2ItemIssueFieldValue".' }],
      ''
    )
  ).toEqual(['issueFieldValues'])

  expect(
    unsupportedItemFieldsFromErrors(
      [
        {
          message: 'No such type ProjectV2ItemIssueFieldValue',
          extensions: { code: 'undefinedType' }
        }
      ],
      ''
    )
  ).toEqual(['issueFieldValues'])

  expect(
    unsupportedItemFieldsFromErrors(
      [
        {
          message: 'Unknown type "ProjectV2ItemIssueFieldValue"',
          type: 'UNKNOWN_TYPE'
        }
      ],
      ''
    )
  ).toEqual(['issueFieldValues'])

  expect(
    unsupportedItemFieldsFromErrors(
      [
        {
          message: 'Invalid fragment target',
          extensions: {
            code: 'FRAGMENT_ON_NON_COMPOSITE',
            typeName: 'ProjectV2ItemIssueFieldValue'
          }
        }
      ],
      ''
    )
  ).toEqual(['issueFieldValues'])

  expect(
    unsupportedItemFieldsFromErrors([], 'Unknown type "ProjectV2ItemIssueFieldValue"')
  ).toEqual(['issueFieldValues'])
})

it('retries project items without issue field values when the host schema rejects them', async () => {
  const owner = 'issue-fields-55958'
  const queries: string[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const query = args.find((arg) => arg.startsWith('query=')) ?? ''
    queries.push(query)
    if (query.includes('ProjectV2ItemIssueFieldValue')) {
      return {
        stdout: JSON.stringify({
          errors: [{ message: 'Unknown type "ProjectV2ItemIssueFieldValue".' }]
        }),
        stderr: ''
      }
    }
    return {
      stdout: JSON.stringify({
        data: {
          organization: {
            projectV2: {
              items: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'PVTI_issue_fields',
                    type: 'ISSUE',
                    updatedAt: '2026-04-01T00:00:00Z',
                    content: {
                      __typename: 'Issue',
                      id: 'I_issue_fields',
                      number: 7,
                      title: 'Ship issue fields',
                      url: 'https://github.com/acme/app/issues/7',
                      state: 'OPEN',
                      repository: { nameWithOwner: 'acme/app' }
                    },
                    fieldValues: { pageInfo: { hasNextPage: false }, nodes: [] }
                  }
                ]
              }
            }
          }
        }
      }),
      stderr: ''
    }
  })

  const args = {
    owner,
    ownerType: 'organization' as const,
    projectNumber: 4,
    query: ''
  }
  const result = await fetchAllItems(args)

  expect(queries[0]).toContain('... on ProjectV2ItemIssueFieldValue')
  expect(queries[0]).toContain('text: value')
  expect(queries[0]).toContain('number: value')
  expect(queries[0]).toContain('date: value')
  expect(queries).toHaveLength(2)
  expect(queries[1]).not.toContain('ProjectV2ItemIssueFieldValue')
  expect(result).toEqual({
    ok: true,
    totalCount: 1,
    parentFieldDropped: false,
    rows: [
      {
        id: 'PVTI_issue_fields',
        itemType: 'ISSUE',
        content: {
          number: 7,
          title: 'Ship issue fields',
          body: null,
          url: 'https://github.com/acme/app/issues/7',
          state: 'OPEN',
          stateReason: null,
          isDraft: null,
          repository: 'acme/app',
          assignees: [],
          labels: [],
          parentIssue: null,
          linkedPullRequests: null,
          subIssuesProgress: null,
          issueType: null
        },
        fieldValuesByFieldId: {},
        updatedAt: '2026-04-01T00:00:00Z',
        position: 0
      }
    ]
  })
  expect(
    getUnsupportedItemFields(ownerScopeKey(owner, 'organization')).has('issueFieldValues')
  ).toBe(true)

  await fetchAllItems(args)
  expect(queries).toHaveLength(3)
  expect(queries[2]).not.toContain('ProjectV2ItemIssueFieldValue')
})
