import { expect, it } from 'vitest'
import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import type { HostedReviewItem } from '../mobile-tasks-project-workspace-types'
import { itemMergeHead } from './merge-head'

const shown = { key: 'k', title: 't', subtitle: '', status: 'Open', updatedAt: '' }
const source = { id: 's', number: 7, title: 't', url: 'u', labels: [], updatedAt: '', author: null }
const repo = { repoId: 'r', repoName: 'r' }
const github = (headSha?: string): HostedReviewItem => ({
  ...shown,
  provider: 'github',
  source: { ...source, ...repo, type: 'pr', state: 'open', headSha }
})
const gitlab: HostedReviewItem = {
  ...shown,
  provider: 'gitlab',
  source: { ...source, ...repo, type: 'mr', state: 'opened' }
}
const text = { body: '', comments: [], labels: [], assignees: [] }
const gitlabDetail: DetailPayload = {
  ...text,
  provider: 'gitlab',
  headSha: 'h1',
  pipelineJobs: []
}
const otherPullRequest: DetailPayload = {
  ...text,
  provider: 'github',
  targetKey: 'other',
  headSha: 'h2',
  reviewRequests: [],
  latestReviews: [],
  checks: [],
  files: []
}

it('holds a merge back until the commit on screen is known', () => {
  expect(itemMergeHead(gitlab, null)).toBeNull()
  expect(itemMergeHead(gitlab, gitlabDetail)).toEqual({ headSha: 'h1' })
  expect(itemMergeHead(github(), null)).toBeNull()
  expect(itemMergeHead(github(), otherPullRequest)).toBeNull()
  expect(itemMergeHead(github('listed'), null)).toEqual({ headSha: 'listed' })
})
