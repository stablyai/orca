import { GitPullRequest } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { resolvePullRequestTabIcon } from '../presentation/pull-request-state-icon'
import { getActivePullRequestTabState } from './active-checks-status'
import { getFolderPullRequestTabState } from './folder-pull-request-tab-state'

const PASSING = 'text-emerald-600 dark:text-emerald-500/80'
const PENDING = 'text-amber-700/90 dark:text-amber-500/85'
const FAILING = 'text-rose-600/90 dark:text-rose-400/90'

type RepoPr = { status: HostedReviewInfo['status']; conflict?: boolean } | null

function repo(name: string): Repo {
  return { id: `repo-${name}`, path: `/src/${name}`, displayName: name, badgeColor: '', addedAt: 0 }
}

function worktree(name: string): Worktree {
  return {
    id: `repo-${name}::/src/${name}`,
    repoId: `repo-${name}`,
    path: `/src/${name}`,
    displayName: name,
    branch: 'feature/checkout',
    head: 'abc123',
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
}

function hostedReviewCache(prs: Record<string, RepoPr>): AppState['hostedReviewCache'] {
  return Object.fromEntries(
    Object.entries(prs).flatMap(([name, pr], index) =>
      pr
        ? [
            [
              getHostedReviewCacheKey(`/src/${name}`, 'feature/checkout', null, `repo-${name}`),
              {
                fetchedAt: 1,
                linkedReviewHintKey: '',
                data: {
                  provider: 'github',
                  number: index + 1,
                  title: name,
                  state: 'open',
                  url: '',
                  status: pr.status,
                  updatedAt: '',
                  mergeable: pr.conflict ? 'CONFLICTING' : 'MERGEABLE'
                } satisfies HostedReviewInfo
              }
            ]
          ]
        : []
    )
  )
}

function folderTabIcon(prs: Record<string, RepoPr>): ReturnType<typeof resolvePullRequestTabIcon> {
  const names = Object.keys(prs)
  const tab = getFolderPullRequestTabState({
    folderIdentity: 'folder-checkout',
    childrenByParentIdentity: new Map([['folder-checkout', names.map(worktree)]]),
    repoMap: new Map(names.map((name) => [`repo-${name}`, repo(name)])),
    hostedReviewCache: hostedReviewCache(prs),
    prCache: {}
  })
  return resolvePullRequestTabIcon(tab)
}

describe('multi-repo Pull request tab icon', () => {
  it.each([
    ['all passing', { web: { status: 'success' }, api: { status: 'success' } }, PASSING],
    ['one pending', { web: { status: 'success' }, api: { status: 'pending' } }, PENDING],
    ['one failing', { web: { status: 'pending' }, api: { status: 'failure' } }, FAILING],
    [
      'one with conflicts',
      { web: { status: 'success' }, api: { status: 'success', conflict: true } },
      FAILING
    ],
    ['some repos without PRs', { web: { status: 'success' }, shared: null }, PASSING]
  ] satisfies [string, Record<string, RepoPr>, string][])(
    'takes the card tone when %s',
    (_, prs, tone) => {
      expect(folderTabIcon(prs)).toEqual({
        icon: GitPullRequest,
        iconClassName: tone,
        state: 'open'
      })
    }
  )

  it('stays uncoloured when no repo has a PR', () => {
    expect(folderTabIcon({ web: null, api: null })).toEqual({ icon: GitPullRequest })
  })
})

describe('single-repo Pull request tab icon', () => {
  it('takes the card tone for an open PR with failing checks', () => {
    const wt = worktree('web')
    const tab = getActivePullRequestTabState({
      activeWorktreeId: wt.id,
      worktreesByRepo: { [wt.repoId]: [wt] },
      repos: [repo('web')],
      prCache: {},
      hostedReviewCache: hostedReviewCache({ web: { status: 'failure' } })
    })
    expect(resolvePullRequestTabIcon(tab)).toEqual({
      icon: GitPullRequest,
      iconClassName: FAILING,
      state: 'open'
    })
  })
})
