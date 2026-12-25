import { describe, expect, it } from 'vitest'
import {
  matchesGitHubWorkItemTarget,
  resolveGitHubWorkItemTarget
} from '../../../../shared/github/work-items/work-item-target'
import { mapIssueWorkItem, mapPullRequestWorkItem } from './work-item'

const issue = {
  number: 5,
  title: 't',
  state: 'open',
  html_url: 'https://github.example.com/o/r/issues/5'
}

describe('mapPullRequestWorkItem', () => {
  it('treats a head owner differing only in case as the same repository', () => {
    const pr = { number: 7, headRepositoryOwner: { login: 'ACME' } }
    expect(mapPullRequestWorkItem(pr, { owner: 'Acme', repo: 'tools' }).isCrossRepository).toBe(
      false
    )
  })
})

describe('mapIssueWorkItem', () => {
  it('addresses a GHES issue through the API host that read it', () => {
    const item = mapIssueWorkItem(issue, { host: 'git.example.com', owner: 'o', repo: 'r' })
    const target = resolveGitHubWorkItemTarget(item)
    expect(target?.repository).toEqual({ host: 'git.example.com', owner: 'o', repo: 'r' })
    expect(target && matchesGitHubWorkItemTarget(item, target)).toBe(true)
  })

  it('leaves dotcom and host-less reads addressed by their URL', () => {
    expect(mapIssueWorkItem(issue, { host: 'github.com', owner: 'o', repo: 'r' }).apiHost).toBe(
      undefined
    )
    expect(mapIssueWorkItem(issue, { owner: 'o', repo: 'r' }).apiHost).toBe(undefined)
  })

  it('reads open blockers from REST and GraphQL summaries and treats a missing summary as unblocked', () => {
    const rest = { ...issue, issue_dependencies_summary: { blocked_by: 2, total_blocked_by: 3 } }
    expect(mapIssueWorkItem(rest).openBlockerCount).toBe(2)
    expect(
      mapIssueWorkItem({ ...issue, issueDependenciesSummary: { blockedBy: 1 } })
    ).toMatchObject({ openBlockerCount: 1 })
    expect(mapIssueWorkItem(issue)).not.toHaveProperty('openBlockerCount')
    expect(
      mapIssueWorkItem({ ...issue, issue_dependencies_summary: { blocked_by: 0 } })
    ).not.toHaveProperty('openBlockerCount')
  })

  it('normalizes REST state_reason and GraphQL stateReason while omitting unknown or absent values', () => {
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', state_reason: 'completed' }).stateReason
    ).toBe('completed')
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', state_reason: 'not_planned' }).stateReason
    ).toBe('not_planned')
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', state_reason: 'duplicate' }).stateReason
    ).toBe('duplicate')
    expect(
      mapIssueWorkItem({ ...issue, state: 'open', state_reason: 'reopened' }).stateReason
    ).toBe('reopened')
    const cliIssue = mapIssueWorkItem({ ...issue, state: 'CLOSED', stateReason: 'COMPLETED' })
    expect(cliIssue).toMatchObject({ state: 'closed', stateReason: 'completed' })
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', stateReason: 'NOT_PLANNED' }).stateReason
    ).toBe('not_planned')
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', stateReason: 'DUPLICATE' }).stateReason
    ).toBe('duplicate')
    expect(mapIssueWorkItem({ ...issue, state: 'open', state_reason: null }).stateReason).toBeNull()
    expect(mapIssueWorkItem({ ...issue, state: 'closed' })).not.toHaveProperty('stateReason')
    expect(
      mapIssueWorkItem({ ...issue, state: 'closed', stateReason: 'UNKNOWN_FUTURE_REASON' })
    ).not.toHaveProperty('stateReason')
  })
})

describe('mapPullRequestWorkItem team review requests', () => {
  const pr = { number: 7, title: 't', state: 'OPEN', url: 'https://github.example.com/o/r/pull/7' }

  it('flags team requests from GraphQL nodes, gh --json and REST', () => {
    const graphql = mapPullRequestWorkItem({
      ...pr,
      reviewRequests: [{ requestedReviewer: { __typename: 'Team', name: 'Team X' } }]
    })
    const ghJson = mapPullRequestWorkItem({
      ...pr,
      reviewRequests: [{ __typename: 'Team', slug: 'org/team-x', name: 'Team X' }]
    })
    const rest = mapPullRequestWorkItem({
      ...pr,
      requested_reviewers: [],
      requested_teams: [{ slug: 'team-x' }]
    })
    for (const item of [graphql, ghJson, rest]) {
      expect(item.hasTeamReviewRequests).toBe(true)
      expect(item.reviewRequests).toEqual([])
    }
  })

  it('clears the flag once reviewer data has no team, and omits it without reviewer data', () => {
    expect(mapPullRequestWorkItem({ ...pr, reviewRequests: [] }).hasTeamReviewRequests).toBe(false)
    expect(
      mapPullRequestWorkItem({ ...pr, requested_reviewers: [], requested_teams: [] })
        .hasTeamReviewRequests
    ).toBe(false)
    expect(mapPullRequestWorkItem(pr)).not.toHaveProperty('hasTeamReviewRequests')
  })
})
