import { expect, it } from 'vitest'
import type { JiraSite } from '../../shared/jira/jira-types'
import { mapJiraIssue } from './jira-issue-mapping'

const LEGACY_SERVER_SITE: JiraSite = {
  id: 'legacy-1',
  siteUrl: 'https://jira.internal.example',
  email: '',
  displayName: 'Legacy Server',
  accountId: 'alice',
  authType: 'server'
}

it('treats missing statusCategory with a resolution as done without misclassifying unresolved or categorized issues', () => {
  const baseFields = {
    summary: 'Fix auth',
    project: { id: '1', key: 'ENG', name: 'Engineering' },
    issuetype: { id: '1', name: 'Bug' },
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-02T00:00:00.000Z'
  }

  const legacyClosed = mapJiraIssue(LEGACY_SERVER_SITE, {
    id: '101',
    key: 'ENG-101',
    fields: {
      ...baseFields,
      status: { id: '5', name: 'Resolved' },
      resolution: { id: '1', name: 'Fixed' }
    }
  })
  expect(legacyClosed.status).toMatchObject({
    name: 'Resolved',
    categoryKey: 'done',
    categoryName: 'Done'
  })

  const legacyOpen = mapJiraIssue(LEGACY_SERVER_SITE, {
    id: '102',
    key: 'ENG-102',
    fields: {
      ...baseFields,
      status: { id: '1', name: 'Open' },
      resolution: null
    }
  })
  expect(legacyOpen.status).toMatchObject({
    name: 'Open',
    categoryKey: 'undefined',
    categoryName: 'No Category'
  })

  const reopenedWithCategory = mapJiraIssue(LEGACY_SERVER_SITE, {
    id: '103',
    key: 'ENG-103',
    fields: {
      ...baseFields,
      status: {
        id: '3',
        name: 'In Progress',
        statusCategory: { key: 'indeterminate', name: 'In Progress', colorName: 'yellow' }
      },
      resolution: { id: '1', name: 'Fixed' }
    }
  })
  expect(reopenedWithCategory.status).toMatchObject({
    name: 'In Progress',
    categoryKey: 'indeterminate',
    categoryName: 'In Progress'
  })

  const explicitNoCategory = mapJiraIssue(LEGACY_SERVER_SITE, {
    id: '104',
    key: 'ENG-104',
    fields: {
      ...baseFields,
      status: {
        id: '9',
        name: 'Custom',
        statusCategory: { key: 'undefined', name: 'No Category' }
      },
      resolution: { id: '1', name: 'Fixed' }
    }
  })
  expect(explicitNoCategory.status).toMatchObject({
    name: 'Custom',
    categoryKey: 'undefined',
    categoryName: 'No Category'
  })
})
