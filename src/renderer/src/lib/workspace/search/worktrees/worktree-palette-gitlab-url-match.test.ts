import { describe, expect, it } from 'vitest'
import { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { worktreeMatchesGitLabUrl } from './worktree-palette-gitlab-url-match'

function createWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'wt-1',
    repoId: 'repo-1',
    path: '/tmp/acme-app/wt-1',
    head: 'abc1234',
    branch: 'refs/heads/feat/mr-42',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat/mr-42',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function createRepo(canonicalKey: string): Repo {
  return {
    id: 'repo-1',
    path: '/tmp/acme-app',
    displayName: 'app',
    badgeColor: '#3b82f6',
    addedAt: 0,
    gitRemoteIdentity: {
      canonicalKey,
      remoteName: 'origin',
      remoteUrl: `ssh://git@${canonicalKey}.git`
    }
  }
}

function parseLink(url: string) {
  const parsed = parseGitLabIssueOrMRLink(url)
  if (!parsed) {
    throw new Error(`Expected valid GitLab URL: ${url}`)
  }
  return parsed
}

describe('worktreeMatchesGitLabUrl', () => {
  it('distinguishes GitLab instances on the same host with different ports', () => {
    const attachedWorktree = createWorktree({
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'mr',
          number: 42,
          url: 'https://gitlab.example.com:8443/acme/app/-/merge_requests/42'
        }
      ]
    })
    const review: HostedReviewInfo = {
      provider: 'gitlab',
      number: 42,
      title: 'Fix port matching',
      state: 'open',
      url: 'https://gitlab.example.com:8443/acme/app/-/merge_requests/42',
      status: 'neutral',
      mergeable: 'UNKNOWN',
      updatedAt: '2026-01-01T00:00:00Z'
    }
    const repo = createRepo('gitlab.example.com/acme/app')
    const samePort = parseLink('https://gitlab.example.com:8443/acme/app/-/merge_requests/42')
    const otherPort = parseLink('https://gitlab.example.com:9443/acme/app/-/merge_requests/42')
    const defaultPort = parseLink('https://gitlab.example.com/acme/app/-/merge_requests/42')

    expect(worktreeMatchesGitLabUrl(attachedWorktree, samePort, repo, null)).toBe(true)
    expect(worktreeMatchesGitLabUrl(attachedWorktree, otherPort, repo, null)).toBe(false)
    expect(worktreeMatchesGitLabUrl(attachedWorktree, defaultPort, repo, null)).toBe(false)

    const reviewOnlyWorktree = createWorktree()
    expect(worktreeMatchesGitLabUrl(reviewOnlyWorktree, samePort, repo, review)).toBe(true)
    expect(worktreeMatchesGitLabUrl(reviewOnlyWorktree, otherPort, repo, review)).toBe(false)
    expect(worktreeMatchesGitLabUrl(reviewOnlyWorktree, defaultPort, repo, review)).toBe(false)
  })

  it('treats default HTTP/HTTPS ports (80, 443) as equivalent to no port', () => {
    const worktree = createWorktree({
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'mr',
          number: 42,
          url: 'https://gitlab.example.com/acme/app/-/merge_requests/42'
        }
      ]
    })
    const explicitHttpsDefault = {
      slug: { host: 'gitlab.example.com:443', path: 'acme/app' },
      type: 'mr' as const,
      number: 42
    }
    const explicitHttpDefault = {
      slug: { host: 'gitlab.example.com:80', path: 'acme/app' },
      type: 'mr' as const,
      number: 42
    }

    expect(worktreeMatchesGitLabUrl(worktree, explicitHttpsDefault, undefined, null)).toBe(true)
    expect(worktreeMatchesGitLabUrl(worktree, explicitHttpDefault, undefined, null)).toBe(true)
  })

  it('keeps dropping the port when matching a URL-less attachment against the git remote identity', () => {
    const bareWorktree = createWorktree({
      linkedItems: [{ provider: 'gitlab', type: 'mr', number: 42 }]
    })
    const repo = createRepo('gitlab.example.com/acme/app')
    const link = parseLink('https://gitlab.example.com:8443/acme/app/-/merge_requests/42')

    expect(worktreeMatchesGitLabUrl(bareWorktree, link, repo, null)).toBe(true)
  })
})
