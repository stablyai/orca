import { describe, expect, it } from 'vitest'
import { buildTaskPageGitHubCreatedIssueStub } from './task-page-github-created-issue'

// Why #98799: the Tasks list sorts cross-repo pages by createdAt, and the shared comparator
// drops the whole page to number order when any row lacks it, burying the created row.
describe('buildTaskPageGitHubCreatedIssueStub', () => {
  it('stamps both updatedAt and createdAt so recency ordering keeps the row on top', () => {
    const stub = buildTaskPageGitHubCreatedIssueStub({
      number: 7,
      repoId: 'repo-1',
      repoHostId: 'local',
      title: 'Login button broken',
      url: 'https://github.com/o/r/issues/7',
      labels: ['bug'],
      assignees: [{ login: 'alice', name: null, avatarUrl: '' }]
    })
    expect(stub.id).toBe('issue:7')
    expect(stub.repoHostId).toBe('local')
    expect(stub.type).toBe('issue')
    expect(stub.state).toBe('open')
    expect(stub.author).toBeNull()
    expect(Date.parse(stub.updatedAt)).not.toBeNaN()
    expect(stub.createdAt).toBeDefined()
    expect(Date.parse(stub.createdAt ?? '')).not.toBeNaN()
  })
})
