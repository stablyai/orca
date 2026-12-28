import { expect, it } from 'vitest'
import type { JiraIssue, JiraProject } from '#shared/jira/jira-types'
import { searchScopedTaskPageJiraIssues } from './task-page-jira-scoped-search'

it('finds exact Jira keys across a site whose scoped query exceeds the RPC byte limit', async () => {
  const projects = Array.from({ length: 800 }, (_, index): JiraProject => ({
    id: String(index),
    key: `PROJECT${index}`,
    name: `Project ${index}`,
    siteId: 'large-site'
  }))
  function issue(index: number, updatedAt: string): JiraIssue {
    return {
      id: String(index),
      key: `PROJECT${index}-400`,
      url: `https://example.atlassian.net/browse/PROJECT${index}-400`,
      title: 'Resolve permissions',
      project: projects[index],
      issueType: { id: 'task', name: 'Task' },
      status: { id: 'open', name: 'Open', categoryKey: 'new', categoryName: 'To Do' },
      labels: [],
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt
    }
  }
  const exact = [issue(0, '2026-12-02T00:00:00Z'), issue(799, '2026-12-03T00:00:00Z')]
  const textMatch = issue(9, '2026-12-04T00:00:00Z')
  const result = await searchScopedTaskPageJiraIssues(
    '400',
    async (jql, siteId) => {
      expect(Buffer.byteLength(jql, 'utf8')).toBeLessThanOrEqual(8192)
      expect(jql).toContain('openSprints()')
      if (jql.includes('text ~')) {
        return [exact[1], textMatch]
      }
      expect(siteId).toBe('large-site')
      return exact.filter(({ key }) => jql.includes(`"${key}"`))
    },
    'input',
    true,
    null,
    projects,
    'large-site',
    50
  )

  expect(result.issues.map(({ key }) => key)).toEqual([
    'PROJECT799-400',
    'PROJECT0-400',
    'PROJECT9-400'
  ])
})
