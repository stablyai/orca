// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY,
  PullRequestDescriptionSection
} from './pull-request-description-section'

afterEach(() => {
  cleanup()
  window.localStorage.removeItem(PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY)
  vi.restoreAllMocks()
})

function mockOverflow(scrollHeight: number, clientHeight: number): void {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scrollHeight)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(clientHeight)
}

describe('PullRequestDescriptionSection', () => {
  it('opens by default, clamps overflowing bodies with Show more/Show less, and hides button for short bodies', () => {
    mockOverflow(420, 240)
    const { rerender } = render(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body: 'Line 1\n\nLine 2' }, empty: false }}
        onBodySaved={vi.fn()}
      />
    )
    const header = screen.getByRole('button', { name: 'Description' })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    const showMore = screen.getByRole('button', { name: 'Show more' })
    expect(showMore.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(showMore)
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
      'true'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()

    mockOverflow(80, 80)
    rerender(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body: 'Short summary' }, empty: false }}
        onBodySaved={vi.fn()}
      />
    )
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show less' })).toBeNull()
  })

  it('persists collapse globally across remounts without persisting Show more', () => {
    mockOverflow(420, 240)
    const { unmount } = render(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body: 'Long body' }, empty: false }}
        onBodySaved={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Description' }))
    expect(window.localStorage.getItem(PR_SIDEBAR_DESCRIPTION_COLLAPSED_KEY)).toBe('1')
    unmount()

    render(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body: 'Long body' }, empty: false }}
        onBodySaved={vi.fn()}
      />
    )
    const header = screen.getByRole('button', { name: 'Description' })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(header)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()
  })

  it('renders plain non-italic "No description" when loaded empty', () => {
    render(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body: '' }, empty: true }}
        onBodySaved={vi.fn()}
      />
    )
    const empty = screen.getByText('No description')
    expect(empty.className).not.toContain('italic')
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('preserves block heading, paragraph, and list structure in markdown bodies', () => {
    const body = '## Summary\n\nAdds jittered backoff.\n\n## Details\n\n- Caps delay at 30s.'
    render(
      <PullRequestDescriptionSection
        repo={null}
        pr={null}
        descriptionState={{ status: 'loaded', data: { body }, empty: false }}
        onBodySaved={vi.fn()}
      />
    )
    const summaryHeading = screen.getByRole('heading', { level: 2, name: 'Summary' })
    const detailsHeading = screen.getByRole('heading', { level: 2, name: 'Details' })
    const paragraph = screen.getByText('Adds jittered backoff.')
    expect(summaryHeading.tagName).toBe('H2')
    expect(detailsHeading.tagName).toBe('H2')
    expect(paragraph.tagName).toBe('P')
    expect(screen.getByText('Caps delay at 30s.').closest('li')).toBeTruthy()
  })
})
