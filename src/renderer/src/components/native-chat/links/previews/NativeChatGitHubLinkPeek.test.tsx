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
  it('shows compact passed/total count with passing accessible label', () => {
    renderCard(
      prItem({
        checksStatus: 'success',
        checksSummary: {
          state: 'success',
          total: 6,
          passed: 6,
          failed: 0,
          cancelled: 0,
          pending: 0,
          neutral: 0
        }
      })
    )
    const status = screen.getByRole('img', { name: 'Checks passing (6/6)' })
    expect(status.textContent).toBe('6/6')
    expect(screen.getByText('Open')).toBeTruthy()
  })

  it('shows passed/total count with failing accessible label', () => {
    renderCard(
      prItem({
        checksStatus: 'failure',
        checksSummary: {
          state: 'failure',
          total: 6,
          passed: 5,
          failed: 1,
          cancelled: 0,
          pending: 0,
          neutral: 0
        }
      })
    )
    const status = screen.getByRole('img', { name: 'Checks failing (5/6)' })
    expect(status.textContent).toBe('5/6')
  })

  it('shows passed/total count on draft PRs while checks are pending', () => {
    renderCard(
      prItem({
        state: 'draft',
        checksStatus: 'pending',
        checksSummary: {
          state: 'pending',
          total: 6,
          passed: 4,
          failed: 0,
          cancelled: 0,
          pending: 2,
          neutral: 0
        }
      })
    )
    const status = screen.getByRole('img', { name: 'Checks pending (4/6)' })
    expect(status.textContent).toBe('4/6')
    expect(screen.getByText('Draft')).toBeTruthy()
  })

  it('shows passed/total count with canceled accessible label when all failures are cancelled', () => {
    renderCard(
      prItem({
        checksStatus: 'failure',
        checksSummary: {
          state: 'failure',
          total: 6,
          passed: 5,
          failed: 1,
          cancelled: 1,
          pending: 0,
          neutral: 0
        }
      })
    )
    const status = screen.getByRole('img', { name: 'Checks canceled (5/6)' })
    expect(status.textContent).toBe('5/6')
  })

  it('falls back to CI label when checksSummary is absent or contradicts checksStatus', () => {
    const noSummary = renderCard(prItem({ checksStatus: 'failure' }))
    expect(screen.getByRole('img', { name: 'Checks failing' }).textContent).toBe('CI')
    noSummary.unmount()

    renderCard(
      prItem({
        checksStatus: 'success',
        checksSummary: {
          state: 'failure',
          total: 6,
          passed: 5,
          failed: 1,
          cancelled: 0,
          pending: 0,
          neutral: 0
        }
      })
    )
    expect(screen.getByRole('img', { name: 'Checks passing' }).textContent).toBe('CI')
  })

  it('omits CI status when checks are absent, empty, or on merged and closed PRs', () => {
    const empty = renderCard(prItem())
    expect(screen.queryByRole('img')).toBeNull()
    empty.unmount()

    const zero = renderCard(
      prItem({
        checksSummary: {
          state: 'none',
          total: 0,
          passed: 0,
          failed: 0,
          cancelled: 0,
          pending: 0,
          neutral: 0
        }
      })
    )
    expect(screen.queryByRole('img')).toBeNull()
    zero.unmount()

    const merged = renderCard(prItem({ state: 'merged', checksStatus: 'failure' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('Merged')).toBeTruthy()
    merged.unmount()

    renderCard(prItem({ state: 'closed', checksStatus: 'failure' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('Closed')).toBeTruthy()
  })
})
