import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import {
  getParentPrChecksRefreshCandidates,
  runLimitedParentPrChecksRefreshes
} from '@/components/right-sidebar/hosted-review/folder-checks/parent-pr-checks-refresh'
import {
  getFolderPrBadgeOutcome,
  getFolderWorkspaceCardPrDisplay
} from './folder-workspace-card-pr-display'

function review(overrides: Partial<HostedReviewInfo>): HostedReviewInfo {
  return {
    provider: 'github',
    number: 1,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/o/r/pull/1',
    status: 'success',
    updatedAt: '2026-01-01T00:00:00Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

describe('folder PR badge rollup', () => {
  it('fails on a conflicting PR even when its checks pass', () => {
    expect(getFolderPrBadgeOutcome([review({}), review({ mergeable: 'CONFLICTING' })])).toBe(
      'failure'
    )
  })

  it('leaves closed PRs out, as the badge count does', () => {
    expect(getFolderPrBadgeOutcome([review({}), review({ state: 'closed' })])).toBe('success')
    expect(getFolderPrBadgeOutcome([review({ state: 'closed' })])).toBe('neutral')
  })

  it('ranks failure over pending over passing, and merged PRs pass', () => {
    const merged = review({ state: 'merged', status: 'neutral' })
    expect(getFolderPrBadgeOutcome([review({ status: 'pending' }), merged])).toBe('pending')
    expect(getFolderPrBadgeOutcome([merged])).toBe('success')
    expect(getFolderPrBadgeOutcome([])).toBe('neutral')
  })
})

describe('children sharing a repo id and path on two hosts', () => {
  const localRepo: Repo = { id: 'r', path: '/r', displayName: 'r', badgeColor: '', addedAt: 0 }
  const sshRepo: Repo = { ...localRepo, connectionId: 'box', executionHostId: 'ssh:box' }
  const localChild: Worktree = {
    id: 'r::/r/w',
    repoId: 'r',
    hostId: 'local',
    path: '/r/w',
    displayName: 'w',
    branch: 'refs/heads/f',
    head: 'abc',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  const worktrees: Worktree[] = [localChild, { ...localChild, hostId: 'ssh:box' }]

  const cacheKey = (repo: Repo) =>
    getHostedReviewCacheKey(
      repo.path,
      'f',
      null,
      repo.id,
      repo.connectionId,
      repo.executionHostId,
      true
    )

  it.each([
    { order: 'SSH first', repos: [sshRepo, localRepo] },
    { order: 'local first', repos: [localRepo, sshRepo] }
  ])('reads and refreshes each child on its own host ($order)', async ({ repos }) => {
    const display = getFolderWorkspaceCardPrDisplay({
      folderIdentity: 'folder',
      childrenByParentIdentity: new Map([['folder', worktrees]]),
      repoMap: getIndexedRepoMap(repos),
      hostedReviewCache: {
        [cacheKey(localRepo)]: {
          data: review({ number: 1 }),
          fetchedAt: 1,
          linkedReviewHintKey: ''
        },
        [cacheKey(sshRepo)]: {
          data: review({ number: 2, status: 'failure' }),
          fetchedAt: 1,
          linkedReviewHintKey: ''
        }
      },
      prCache: null
    })
    expect(display).toMatchObject({ number: 2, status: 'failure' })

    const askedHosts: (string | undefined)[] = []
    const outcomes = await runLimitedParentPrChecksRefreshes({
      candidates: getParentPrChecksRefreshCandidates({ worktrees, repos }),
      fetchHostedReviewForBranch: async (_path, _branch, options) => {
        askedHosts.push(options.repoOwnerExecutionHostId)
        return null
      }
    })
    expect(askedHosts.sort()).toEqual(['local', 'ssh:box'])
    expect(outcomes.size).toBe(2)
  })
})
