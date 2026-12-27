import { describe, expect, it } from 'vitest'
import {
  parseClaudeLinearComments,
  parseClaudeLinearIssue,
  parseClaudeLinearPage,
  parseClaudeLinearViewer,
  unwrapMcpToolResult
} from './claude-linear-output'

const workspace = {
  id: 'org-1',
  organizationId: 'org-1',
  organizationName: 'Example',
  displayName: 'sam',
  email: null,
  viaClaude: true
} as const

const issuesIn = (reply: unknown) =>
  parseClaudeLinearPage(reply, 'issues', (issue) => parseClaudeLinearIssue(issue, workspace))

const row = {
  id: 'issue-1',
  identifier: 'DEMO-1',
  title: 'Water the office plants',
  url: 'https://linear.app/example/issue/DEMO-1',
  status: 'Doing',
  statusType: 'started',
  priority: 'High',
  estimate: '3 Points',
  team: { id: 'team-1', name: 'Demo', key: 'DEMO' },
  project: { id: 'project-1', name: 'Greenery', identifier: 'greenery' },
  assignee: { id: 'user-1', name: 'Sam Example', displayName: 'sam' },
  labels: [{ id: 'label-1', name: 'Chore' }],
  dueDate: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  gitBranchName: 'sam/demo-1'
}

describe('Linear MCP output read through Claude Code', () => {
  it('maps an issue to the shape the API path returns', () => {
    const subIssues = {
      items: [
        {
          id: 'issue-2',
          identifier: 'DEMO-2',
          title: 'Buy a can',
          url: 'https://linear.app/example/issue/DEMO-2',
          status: 'Todo',
          statusType: 'unstarted'
        }
      ]
    }
    expect(issuesIn({ issues: [{ ...row, subIssues }], page: { hasMore: true } })).toEqual({
      hasMore: true,
      rowCount: 1,
      items: [
        {
          id: 'issue-1',
          identifier: 'DEMO-1',
          title: 'Water the office plants',
          url: 'https://linear.app/example/issue/DEMO-1',
          state: { name: 'Doing', type: 'started', color: '#f2c94c' },
          viaClaude: true,
          readOnly: true,
          workspaceId: 'org-1',
          workspaceName: 'Example',
          branchName: 'sam/demo-1',
          description: undefined,
          team: { id: 'team-1', name: 'Demo', key: 'DEMO' },
          project: { id: 'project-1', name: 'Greenery' },
          subIssues: [
            {
              id: 'issue-2',
              identifier: 'DEMO-2',
              title: 'Buy a can',
              url: 'https://linear.app/example/issue/DEMO-2',
              state: { name: 'Todo', type: 'unstarted', color: '#e2e2e2' }
            }
          ],
          labels: ['Chore'],
          labelIds: ['label-1'],
          assignee: { id: 'user-1', displayName: 'sam' },
          estimate: 3,
          priority: 2,
          dueDate: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z'
        }
      ]
    })
  })

  it('drops rows it cannot trust and keeps the rest', () => {
    const issues = [
      { ...row, id: 7 },
      { ...row, id: 'bad-url', url: 'javascript:alert(1)' },
      { ...row, id: 'bad-date', updatedAt: 'yesterday-ish' },
      null,
      { ...row, statusType: '__proto__', priority: { toString: 'x' }, labels: 'none', assignee: [] }
    ]
    const parsed = issuesIn({ issues }).items
    expect(parsed.map(({ id }) => id)).toEqual(['issue-1'])
    expect(parsed[0]).toMatchObject({ priority: 0, labels: [], state: { color: '#bec2c8' } })
    expect(parsed[0].assignee).toBeUndefined()
  })

  it('lists comments and replies oldest first, with whoever wrote them', () => {
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`
    const items = [
      { id: 'c3', createdAt: at(3), body: 'Done', author: null, authorName: 'Alex' },
      {
        id: 'c1',
        createdAt: at(1),
        body: 'Which plants?',
        author: { id: 'user-1', type: 'User', name: 'Sam Example' },
        authorName: null,
        replies: [{ id: 'c2', createdAt: at(2), body: 'The ferns' }]
      },
      { id: 'c4', createdAt: 'soon', body: 'dropped' }
    ]
    expect(parseClaudeLinearComments({ entities: [{ comments: { items } }] })).toEqual([
      {
        id: 'c1',
        createdAt: at(1),
        body: 'Which plants?',
        user: { displayName: 'Sam Example' }
      },
      { id: 'c2', createdAt: at(2), body: 'The ferns' },
      { id: 'c3', createdAt: at(3), body: 'Done', user: { displayName: 'Alex' } }
    ])
  })

  it('reports an unusable reply as a failure, not as no issues', () => {
    const failure = 'Could not read from Linear through Claude Code. Try again.'
    expect(issuesIn({ issues: [] }).items).toEqual([])
    expect(() => issuesIn({ items: [row] })).toThrow(failure)
    expect(() => issuesIn({ issues: [{}] })).toThrow(failure)
    expect(() => parseClaudeLinearComments({ entities: [] })).toThrow(failure)
    expect(() => parseClaudeLinearViewer({ user: { id: 'user-1' } })).toThrow(failure)
  })

  it('reads structured or text results and refuses tool errors', () => {
    const content = [{ type: 'text', text: '{"issues":[]}' }]
    expect(unwrapMcpToolResult({ content })).toEqual({ issues: [] })
    expect(unwrapMcpToolResult({ content, structuredContent: { page: 1 } })).toEqual({ page: 1 })
    expect(() => unwrapMcpToolResult({ content, isError: true })).toThrow('MCP tool failed')
    expect(() => unwrapMcpToolResult({ content: [{ type: 'text', text: '[]' }] })).toThrow(
      'no JSON object'
    )
  })
})
