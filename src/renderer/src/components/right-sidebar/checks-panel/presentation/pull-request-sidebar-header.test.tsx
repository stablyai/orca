// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiBlockerActionButton } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'

const HOUR = 3_600_000
const createdAt = new Date(Date.now() - 72 * HOUR).toISOString()

const review: HostedReviewInfo = {
  provider: 'github',
  number: 128,
  title: 'Add header layout',
  state: 'open',
  url: 'https://github.com/acme/web/pull/128',
  status: 'success',
  mergeable: 'MERGEABLE',
  updatedAt: new Date(Date.now() - HOUR).toISOString()
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the header reads only these model fields.
const model = {
  settings: null,
  activeWorktreeId: 'wt',
  isRefreshing: false,
  editingTitle: false,
  handleRefresh: vi.fn(),
  handleOpenPR: vi.fn(),
  handleStartEdit: vi.fn()
} as never

/** Lays the row out at `rowWidth`, with every child `childWidth` wide at full text. */
function layout(rowWidth: number, childWidth: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(rowWidth)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(childWidth)
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(childWidth)
}

function renderHeader() {
  return render(
    <PullRequestSidebarHeader
      review={review}
      model={model}
      titleInputRef={{ current: null }}
      author="ann"
      createdAt={createdAt}
      inlineActions={
        <AiBlockerActionButton
          action={{ label: 'Fix checks', busy: false, disabled: false, onClick: vi.fn() }}
        />
      }
    />
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PullRequestSidebarHeader', () => {
  it('stacks title, then the author | #N | opened-time byline, then the action', () => {
    layout(1000, 10)
    const { container } = renderHeader()
    const title = screen.getByRole('button', { name: 'Add header layout' })
    const number = screen.getByRole('button', { name: 'acme/web #128 | Open on GitHub' })
    const action = screen.getByRole('button', { name: 'Fix checks' })
    const time = container.querySelector('time')!
    expect(time.textContent).toBe('3d ago')
    expect(time.getAttribute('dateTime')).toBe(createdAt)
    expect(container.textContent).not.toContain('·')
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(title, number) && follows(number, time) && follows(time, action)).toBe(true)
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
  })

  it('keeps the action icon when narrow and moves only Refresh into the menu', () => {
    layout(200, 300)
    renderHeader()
    expect(screen.getByRole('button', { name: 'Fix checks' }).querySelector('svg')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
  })
})
