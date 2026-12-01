import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { LinearIssueLinkedPullRequest } from '../../../../../../shared/linear/issue-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  LinearIssueLinkedPullRequestRow,
  LinearIssueLinkedPullRequestsSection
} from './linear-issue-linked-pull-requests'

function linked(
  number: number,
  title: string,
  url = `https://github.com/sample-org/sample-app/pull/${number}`,
  subtitle?: string
): LinearIssueLinkedPullRequest {
  return { id: `attachment-${number}`, title, url, subtitle }
}

function githubPR(
  pullRequest: LinearIssueLinkedPullRequest,
  number: number,
  state: GitHubWorkItem['state'],
  checksSummary?: GitHubWorkItem['checksSummary']
): GitHubWorkItem {
  return {
    id: `pr:${number}`,
    type: 'pr',
    number,
    title: pullRequest.title,
    state,
    url: pullRequest.url,
    labels: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    author: 'sample-user',
    repoId: 'sample-app',
    checksSummary
  }
}

const openPR = linked(42, 'Add a progress bar to the setup wizard')
const draftPR = linked(43, 'Track wizard completion in analytics')
const mergedPR = linked(41, 'Remove the legacy onboarding tour')
const otherRepoPR = linked(
  7,
  'Share the wizard copy with the marketing site',
  'https://github.com/another-org/marketing-site/pull/7'
)
const gitlabMR = linked(
  12,
  'Localize the setup wizard',
  'https://gitlab.com/sample-group/sample-app/-/merge_requests/12',
  'Open'
)

const rows = (
  <LinearIssueLinkedPullRequestsSection>
    <LinearIssueLinkedPullRequestRow
      pullRequest={openPR}
      item={githubPR(openPR, 42, 'open', {
        state: 'success',
        total: 3,
        passed: 3,
        failed: 0,
        pending: 0,
        neutral: 0
      })}
      opensInOrca
      onOpen={() => {}}
    />
    <LinearIssueLinkedPullRequestRow
      pullRequest={draftPR}
      item={githubPR(draftPR, 43, 'draft', {
        state: 'pending',
        total: 4,
        passed: 2,
        failed: 0,
        pending: 2,
        neutral: 0
      })}
      opensInOrca
      onOpen={() => {}}
    />
    <LinearIssueLinkedPullRequestRow
      pullRequest={mergedPR}
      item={githubPR(mergedPR, 41, 'merged', {
        state: 'success',
        total: 3,
        passed: 3,
        failed: 0,
        pending: 0,
        neutral: 0
      })}
      opensInOrca
      onOpen={() => {}}
    />
    <LinearIssueLinkedPullRequestRow
      pullRequest={otherRepoPR}
      item={null}
      opensInOrca={false}
      onOpen={() => {}}
    />
    <LinearIssueLinkedPullRequestRow
      pullRequest={gitlabMR}
      item={null}
      opensInOrca={false}
      onOpen={() => {}}
    />
  </LinearIssueLinkedPullRequestsSection>
)

export const mixedStates = defineFixture({ width: 760, render: () => rows })

export const narrow = defineFixture({ width: 420, render: () => rows })
