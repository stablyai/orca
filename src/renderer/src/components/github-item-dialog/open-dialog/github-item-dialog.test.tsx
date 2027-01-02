import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import GitHubItemDialog from './github-item-dialog'

const hookState = {
  loading: false,
  detailsPending: true,
  detailsLoaded: false,
  isIssuePage: true
}

const capturedIssueBodyProps: Array<{ loading: boolean; detailsLoaded: boolean }> = []
const capturedPRTabsProps: Array<{ loading: boolean; detailsLoaded: boolean }> = []

vi.mock('@/store/slices/worktrees/listing/use-worktree-catalog', () => ({
  useAllWorktrees: () => []
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ allWorktrees: () => [] }) }
}))

vi.mock('../load-item-details/use-github-work-item-details', () => ({
  useGitHubWorkItemDetails: () => ({
    targetContext: null,
    refreshTask: undefined,
    refreshing: false,
    acceptedRefresh: null,
    canRefreshTask: false,
    refreshUnsupported: false,
    showRefreshTask: false,
    tab: 'conversation',
    setTab: vi.fn(),
    canUseDetailsRepoContext: true,
    detailsCacheKey: 'owner/repo#42',
    details: null,
    loading: hookState.loading,
    detailsPending: hookState.detailsPending,
    error: null,
    detailsLoaded: hookState.detailsLoaded,
    displayWorkItem: null,
    addressedWorkItem: null,
    appendOptimisticComment: vi.fn(),
    invalidateCurrentDetailsCache: vi.fn(),
    retryStartingWsl: vi.fn(),
    handlePRFileViewedChange: vi.fn(),
    pendingViewedPaths: new Set<string>(),
    isIssuePage: hookState.isIssuePage
  })
}))

vi.mock('../load-item-details/failed-details-reread', () => ({
  FailedDetailsRereadContext: React.createContext(null),
  FailedDetailsRereadNotice: () => null,
  useFailedDetailsReread: () => null
}))

vi.mock('./use-github-item-dialog-link-copy', () => ({
  useGitHubItemDialogLinkCopy: () => ({
    linkCopied: false,
    setLinkCopyButtonRef: vi.fn(),
    handleCopyWorkItemLink: vi.fn()
  })
}))

vi.mock('./github-item-dialog-issue-header', () => ({
  GitHubItemDialogIssueHeader: () => null
}))

vi.mock('./github-item-dialog-pr-header', () => ({
  GitHubItemDialogPRHeader: () => null
}))

vi.mock('../edit-item-fields/gh-edit-section', () => ({
  GHEditSection: () => null
}))

vi.mock('./github-item-dialog-issue-body', () => ({
  GitHubItemDialogIssueBody: (props: { loading: boolean; detailsLoaded: boolean }) => {
    capturedIssueBodyProps.push({ loading: props.loading, detailsLoaded: props.detailsLoaded })
    return null
  }
}))

vi.mock('./github-item-dialog-pr-tabs', () => ({
  GitHubItemDialogPRTabs: (props: { loading: boolean; detailsLoaded: boolean }) => {
    capturedPRTabsProps.push({ loading: props.loading, detailsLoaded: props.detailsLoaded })
    return null
  }
}))

function makeItem(type: 'issue' | 'pr'): GitHubWorkItem {
  return {
    id: `${type}-42`,
    type,
    number: 42,
    title: 'Sample item',
    state: 'open',
    url: `https://github.com/owner/repo/${type === 'issue' ? 'issues' : 'pull'}/42`,
    repoId: 'repo-1',
    labels: [],
    author: 'alice',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z'
  } as GitHubWorkItem
}

describe('GitHubItemDialog loading state', () => {
  beforeEach(() => {
    capturedIssueBodyProps.length = 0
    capturedPRTabsProps.length = 0
    hookState.loading = false
    hookState.detailsPending = true
    hookState.detailsLoaded = false
    hookState.isIssuePage = true
  })

  it('passes detailsPending instead of loading to GitHubItemDialogIssueBody on first uncached render', () => {
    renderToStaticMarkup(
      <GitHubItemDialog
        workItem={makeItem('issue')}
        repoPath="/repo"
        repoId="repo-1"
        onUse={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(capturedIssueBodyProps).toEqual([{ loading: true, detailsLoaded: false }])
  })

  it('passes detailsPending instead of loading to GitHubItemDialogPRTabs on first uncached render', () => {
    hookState.isIssuePage = false

    renderToStaticMarkup(
      <GitHubItemDialog
        workItem={makeItem('pr')}
        repoPath="/repo"
        repoId="repo-1"
        onUse={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(capturedPRTabsProps).toEqual([{ loading: true, detailsLoaded: false }])
  })
})
