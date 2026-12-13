import { describe, expect, it } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { filterLinkedJiraIssues } from './task-page-jira-linked-issues'

const makeIssue = (
  key: string,
  title: string,
  projectName: string,
  assigneeName?: string
): JiraIssue => ({
  id: key,
  key,
  title,
  url: `https://example.atlassian.net/browse/${key}`,
  project: { id: 'p1', key: 'PROJ', name: projectName },
  issueType: { id: 't1', name: 'Bug' },
  status: { id: 's1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
  labels: [],
  ...(assigneeName ? { assignee: { accountId: 'u1', displayName: assigneeName } } : {}),
  updatedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z'
})

describe('filterLinkedJiraIssues', () => {
  it('matches NFD-stored fields with NFC queries and vice versa', () => {
    const issues = [
      makeIssue('PROJ-1', 'Café crash'.normalize('NFD'), 'Core'),
      makeIssue('PROJ-2', 'Login bug', 'Münich'.normalize('NFD'), 'José'.normalize('NFD')),
      makeIssue('PROJ-3', 'Résumé upload'.normalize('NFC'), 'Docs')
    ]

    expect(filterLinkedJiraIssues(issues, 'café'.normalize('NFC')).map((i) => i.key)).toEqual([
      'PROJ-1'
    ])
    expect(filterLinkedJiraIssues(issues, 'josé'.normalize('NFC')).map((i) => i.key)).toEqual([
      'PROJ-2'
    ])
    expect(filterLinkedJiraIssues(issues, 'münich'.normalize('NFC')).map((i) => i.key)).toEqual([
      'PROJ-2'
    ])
    expect(filterLinkedJiraIssues(issues, 'résumé'.normalize('NFD')).map((i) => i.key)).toEqual([
      'PROJ-3'
    ])
    expect(filterLinkedJiraIssues(issues, 'cafe').map((i) => i.key)).toEqual(['PROJ-1'])
  })
})
