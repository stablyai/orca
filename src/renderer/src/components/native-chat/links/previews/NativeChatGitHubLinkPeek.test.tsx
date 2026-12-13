// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type * as Preview from './native-chat-github-link-preview'
import { NativeChatGitHubPeekBody } from './NativeChatGitHubLinkPeek'

const mockState = vi.hoisted((): { item: GitHubWorkItem | null } => ({
  item: null
}))

vi.mock('./native-chat-github-link-preview', async (importOriginal) => {
  const actual: typeof Preview = await importOriginal()
  return {
    ...actual,
    readGitHubLinkPreviewByKey: () => mockState.item,
    subscribeGitHubLinkPreview: () => () => {},
    loadGitHubLinkPreview: async () => mockState.item,
    loadRoutedGitHubLinkPreview: async () => mockState.item
  }
})

afterEach(() => {
  cleanup()
  mockState.item = null
})

function prItem(overrides: Partial<GitHubWorkItem> = {}): GitHubWorkItem {
  return {
    id: 'pr:412',
    type: 'pr',
    number: 412,
    title: 'Show CI status on inline PR preview card',
    state: 'open',
    url: 'https://github.com/acme/demo/pull/412',
    labels: [],
    updatedAt: '2026-12-12T10:00:00Z',
    author: 'octocat',
    repoId: 'repo-1',
    ...overrides
  }
}

function renderCard(item: GitHubWorkItem) {
  mockState.item = item
  return render(
    <NativeChatGitHubPeekBody
      source={{ kind: 'routed', authorityKey: 'local' }}
      link={{ slug: { owner: 'acme', repo: 'demo', host: 'github.com' }, number: 412, type: 'pr' }}
    />
  )
}

describe('NativeChatGitHubPeekBody CI status', () => {
  it('shows Checks passing for an open PR with passing rollup status', () => {
    renderCard(prItem({ checksStatus: 'success' }))
    expect(screen.getByText('Checks passing')).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
  })

  it('shows Checks failing for an open PR with failing rollup status', () => {
    renderCard(prItem({ checksStatus: 'failure' }))
    expect(screen.getByText('Checks failing')).toBeTruthy()
  })

  it('shows Checks pending for a draft PR with pending rollup status', () => {
    renderCard(prItem({ state: 'draft', checksStatus: 'pending' }))
    expect(screen.getByText('Checks pending')).toBeTruthy()
    expect(screen.getByText('Draft')).toBeTruthy()
  })

  it('shows Checks canceled when checksSummary reports only cancelled failures', () => {
    renderCard(
      prItem({
        checksStatus: 'failure',
        checksSummary: {
          state: 'failure',
          total: 2,
          passed: 1,
          failed: 1,
          cancelled: 1,
          pending: 0,
          neutral: 0
        }
      })
    )
    expect(screen.getByText('Checks canceled')).toBeTruthy()
  })

  it('omits CI status when checks are absent or on merged and closed PRs', () => {
    const { unmount } = renderCard(prItem())
    expect(screen.queryByText(/Checks/i)).toBeNull()
    unmount()

    const merged = renderCard(prItem({ state: 'merged', checksStatus: 'failure' }))
    expect(screen.queryByText(/Checks/i)).toBeNull()
    expect(screen.getByText('Merged')).toBeTruthy()
    merged.unmount()

    renderCard(prItem({ state: 'closed', checksStatus: 'failure' }))
    expect(screen.queryByText(/Checks/i)).toBeNull()
    expect(screen.getByText('Closed')).toBeTruthy()
  })
})
