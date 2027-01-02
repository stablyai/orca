import { act } from 'react'
import { getGitHubPRCacheKey, getGitHubRepoCacheKey } from '#shared/github/cache/github-cache-key'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { Repo } from '#shared/repository/repo-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Worktree } from '#shared/worktree/types'

export const REPO: Repo = {
  id: 'repo-revisit-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
export const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }

export const makePR = (number: number, ov?: Partial<PRInfo>): PRInfo => ({
  number,
  title: `PR #${number}`,
  state: 'open',
  url: `https://github.com/acme/app/pull/${number}`,
  checksStatus: 'success',
  updatedAt: '2026-12-16T10:00:00Z',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headSha: `sha-${number}-v1`,
  prRepo: PR_REPO,
  ...ov
})

export const makeWt = (
  id: string,
  branch: string,
  head = 'head-1',
  ov?: Partial<Worktree>
): Worktree => ({
  id,
  repoId: REPO.id,
  path: `${REPO.path}/${id}`,
  head,
  branch: `refs/heads/${branch}`,
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  hostId: 'local',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  ...ov
})
export const makeCheck = (name: string, runId = 1): PRCheckDetail => ({
  name,
  status: 'completed',
  conclusion: 'success',
  url: `https://github.com/acme/app/runs/${runId}`
})
export const makeComment = (id: number, author: string, body: string): PRComment => ({
  id,
  author,
  authorAvatarUrl: '',
  body,
  createdAt: '2026-12-16T09:00:00Z',
  url: `https://github.com/acme/app/pull/42#issuecomment-${id}`,
  viewerDidAuthor: true
})
export const CHECK_SAMPLE = [makeCheck('unit-tests', 1)]
export const COMMENT_SAMPLE = [
  makeComment(101, 'alex', 'Initial comment body'),
  makeComment(102, 'sam', 'Second comment body')
]
export const prKeyFor = (b: string) =>
  getGitHubPRCacheKey(REPO.path, REPO.id, b, null, null, REPO.executionHostId, true)
export const repoKeyFor = (s: string) =>
  getGitHubRepoCacheKey(REPO.path, REPO.id, s, null, null, REPO.executionHostId, true)
export const STATUS = {
  entries: [],
  branch: 'feature-42',
  head: 'head-1',
  upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
}
export const ELIGIBILITY = {
  provider: 'github' as const,
  review: { number: 42, url: 'https://github.com/acme/app/pull/42' },
  canCreate: false,
  blockedReason: 'existing_review' as const,
  nextAction: 'open_existing_review' as const,
  reviewLookupOutcome: 'found' as const
}

export const startAct = <T>(fn: () => Promise<T>) => {
  let result!: Promise<T>
  act(() => void (result = fn()))
  return result
}
