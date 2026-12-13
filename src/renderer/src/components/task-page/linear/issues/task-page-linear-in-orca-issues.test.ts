import { describe, expect, it } from 'vitest'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import { filterLinearIssuesBySearchQuery } from './task-page-linear-in-orca-issues'

const makeIssue = (
  identifier: string,
  title: string,
  teamName: string,
  assigneeName?: string
): LinearIssue => ({
  id: identifier,
  identifier,
  title,
  url: `https://linear.app/team/issue/${identifier}`,
  state: { name: 'Todo', type: 'unstarted', color: '#888' },
  team: { id: 'team-1', name: teamName, key: 'TEAM' },
  labels: [],
  labelIds: [],
  ...(assigneeName ? { assignee: { id: 'user-1', displayName: assigneeName } } : {}),
  priority: 0,
  updatedAt: '2026-01-01T00:00:00Z'
})

describe('filterLinearIssuesBySearchQuery', () => {
  it('matches NFD-stored fields with NFC queries and vice versa', () => {
    const issues = [
      makeIssue('TEAM-1', 'Café crash'.normalize('NFD'), 'Core'),
      makeIssue('TEAM-2', 'Login bug', 'Münich'.normalize('NFD'), 'José'.normalize('NFD')),
      makeIssue('TEAM-3', 'Résumé upload'.normalize('NFC'), 'Docs')
    ]

    expect(
      filterLinearIssuesBySearchQuery(issues, 'café'.normalize('NFC')).map((i) => i.identifier)
    ).toEqual(['TEAM-1'])
    expect(
      filterLinearIssuesBySearchQuery(issues, 'josé'.normalize('NFC')).map((i) => i.identifier)
    ).toEqual(['TEAM-2'])
    expect(
      filterLinearIssuesBySearchQuery(issues, 'münich'.normalize('NFC')).map((i) => i.identifier)
    ).toEqual(['TEAM-2'])
    expect(
      filterLinearIssuesBySearchQuery(issues, 'résumé'.normalize('NFD')).map((i) => i.identifier)
    ).toEqual(['TEAM-3'])
    expect(filterLinearIssuesBySearchQuery(issues, 'cafe').map((i) => i.identifier)).toEqual([
      'TEAM-1'
    ])
  })
})
