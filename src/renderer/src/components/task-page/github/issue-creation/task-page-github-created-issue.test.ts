import { describe, expect, it } from 'vitest'
import { taskCreatedIssueMatchesFilter } from '#shared/work-items/task-created-issue-filter-match'
import { buildTaskPageGitHubCreatedIssueStub } from './task-page-github-created-issue'

// Why #98799: the Tasks list sorts cross-repo pages by createdAt, and the shared comparator
// drops the whole page to number order when any row lacks it, burying the created row.
describe('buildTaskPageGitHubCreatedIssueStub', () => {
  it('stamps both updatedAt and createdAt so recency ordering keeps the row on top', () => {
    const stub = buildTaskPageGitHubCreatedIssueStub({
      number: 7,
      repoId: 'repo-1',
      title: 'Login button broken',
      url: 'https://github.com/o/r/issues/7',
      labels: ['bug'],
      assignees: [{ login: 'alice', name: null, avatarUrl: '' }],
      notApplied: undefined
    })
    expect(stub.id).toBe('issue:7')
    expect(stub.type).toBe('issue')
    expect(stub.state).toBe('open')
    expect(stub.author).toBeNull()
    expect(Date.parse(stub.updatedAt)).not.toBeNaN()
    expect(stub.createdAt).toBeDefined()
    expect(Date.parse(stub.createdAt ?? '')).not.toBeNaN()
  })

  it('never matches a filter on a label or assignee GitHub left off the issue', () => {
    const stub = buildTaskPageGitHubCreatedIssueStub({
      number: 8,
      repoId: 'repo-1',
      title: 'Login button broken',
      url: 'https://github.com/o/r/issues/8',
      labels: ['bug', 'needs triage'],
      assignees: [
        { login: 'alice', name: null, avatarUrl: '' },
        { login: 'bob', name: null, avatarUrl: '' }
      ],
      notApplied: { labels: ['needs triage'], assignees: ['alice'] }
    })
    const reasonFor = (query: string): string =>
      taskCreatedIssueMatchesFilter({
        query,
        identityLogin: 'alice',
        state: stub.state,
        title: stub.title,
        body: '',
        labels: stub.labels,
        assigneeLogins: (stub.assignees ?? []).map(({ login }) => login)
      }).reason
    expect(reasonFor('is:issue label:bug assignee:bob')).toBe('created-insert')
    for (const query of [
      'is:issue label:"needs triage"',
      'is:issue label:bug label:"needs triage"',
      'is:issue assignee:alice',
      'is:issue assignee:@me'
    ]) {
      expect(reasonFor(query), query).toBe('created-skip-filter-mismatch')
    }
  })
})
