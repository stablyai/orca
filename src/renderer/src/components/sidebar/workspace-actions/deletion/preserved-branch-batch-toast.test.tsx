// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

const openModal = vi.hoisted(() => vi.fn())

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      openModal,
      repos: []
    })
  }
}))

import { PreservedBranchBatchReviewDialog } from './PreservedBranchBatchReviewDialog'
import { showPreservedBranchBatchToast } from './preserved-branch-batch-toast'

const TWO_BRANCHES: PreservedBranchCleanup[] = [
  { worktreeId: 'repo-1:wt-1', branchName: 'feat/alpha', expectedHead: '1111111' },
  { worktreeId: 'repo-1:wt-2', branchName: 'feat/beta', expectedHead: '2222222' }
]

const ONE_BRANCH: PreservedBranchCleanup[] = [
  { worktreeId: 'repo-1:wt-1', branchName: 'feat/solo', expectedHead: '3333333' }
]

function settleToastDismiss(): void {
  for (let i = 0; i < 3; i++) {
    act(() => vi.advanceTimersByTime(1000))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  openModal.mockReset()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  render(<Toaster closeButton />)
})

afterEach(() => {
  act(() => {
    toast.dismiss()
    vi.runAllTimers()
  })
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('showPreservedBranchBatchToast', () => {
  it('renders the one-row 320px toast with bold branch line, outlined Review button, single right close control, and no icon', () => {
    act(() => showPreservedBranchBatchToast(12, TWO_BRANCHES))
    act(() => vi.advanceTimersByTime(0))

    const line1 = screen.getByText('12 workspaces removed')
    const line2 = screen.getByText('2 branches to review')
    const reviewButton = screen.getByRole('button', { name: 'Review' })
    const closeButtons = screen.getAllByRole('button', { name: 'Close' })

    expect(closeButtons).toHaveLength(1)
    const closeButton = closeButtons[0]

    const card = line1.closest('[data-preserved-branch-batch-toast]')
    expect(card).toBeTruthy()
    expect(card?.className).toContain('w-[min(320px,calc(100vw-96px))]')

    const row = card?.firstElementChild
    expect(row?.className).toContain('flex')
    expect(row?.className).toContain('items-center')
    expect(row?.className).toContain('gap-2')
    expect(row?.children).toHaveLength(3)
    expect(row?.lastElementChild).toBe(closeButton)

    expect(line1.className).toContain('font-normal')
    expect(line1.className).toContain('text-popover-foreground/80')
    expect(line2.className).toContain('font-semibold')
    expect(line2.className).toContain('text-popover-foreground')

    expect(reviewButton.getAttribute('data-variant')).toBe('outline')
    expect(reviewButton.className).not.toContain('w-full')
    expect(reviewButton.querySelector('svg')).toBeNull()

    const sonnerToast = card?.closest('[data-sonner-toast]')
    expect(sonnerToast?.querySelector('[data-icon]')).toBeNull()
    expect(sonnerToast?.querySelectorAll('[data-close-button]')).toHaveLength(1)

    // Stays open indefinitely while actionable branches exist
    act(() => vi.advanceTimersByTime(10 * 60_000))
    expect(screen.getByText('12 workspaces removed')).toBeTruthy()
  })

  it('uses singular copy when one workspace and one branch are reported', () => {
    act(() => showPreservedBranchBatchToast(1, ONE_BRANCH))
    act(() => vi.advanceTimersByTime(0))

    expect(screen.getByText('1 workspace removed')).toBeTruthy()
    expect(screen.getByText('1 branch to review')).toBeTruthy()
  })

  it('opens the preserved-branch-review modal and dismisses the toast when Review is clicked', () => {
    act(() => showPreservedBranchBatchToast(3, TWO_BRANCHES))
    act(() => vi.advanceTimersByTime(0))

    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    settleToastDismiss()

    expect(openModal).toHaveBeenCalledTimes(1)
    expect(openModal).toHaveBeenCalledWith('preserved-branch-review', { branches: TWO_BRANCHES })
    expect(screen.queryByText('3 workspaces removed')).toBeNull()
  })

  it('dismisses the toast when the single close button is clicked', () => {
    act(() => showPreservedBranchBatchToast(3, TWO_BRANCHES))
    act(() => vi.advanceTimersByTime(0))

    const closeButtons = screen.getAllByRole('button', { name: 'Close' })
    expect(closeButtons).toHaveLength(1)

    fireEvent.click(closeButtons[0])
    settleToastDismiss()

    expect(screen.queryByText('3 workspaces removed')).toBeNull()
  })
})

describe('PreservedBranchBatchReviewDialog', () => {
  it('explains why git kept the branches under the dialog description', () => {
    render(
      <PreservedBranchBatchReviewDialog
        branches={TWO_BRANCHES}
        open
        onOpenChange={() => undefined}
        onForceDelete={() => undefined}
      />
    )

    expect(
      screen.getByText('Git kept these because they may contain unmerged commits.')
    ).toBeTruthy()
  })
})
