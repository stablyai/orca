// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'

// Guards config/patches/sonner@2.0.7.patch: a toast reissued with the id of one still being
// dismissed must show, not be removed with the old one.
const ID = 'reissued-toast'
const GAPS = [0, 20, 100, 250]

// Why stepped: sonner's removal hops frame → render → effect → timer, so React must flush between.
function elapse(ms: number): void {
  for (let left = ms; left > 0; left -= 4) {
    act(() => vi.advanceTimersByTime(Math.min(4, left)))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  render(<Toaster closeButton />)
})
afterEach(() => {
  act(() => toast.dismiss())
  elapse(1000)
  cleanup()
  vi.useRealTimers()
})

function reissueAfter(gap: number, dismiss: () => void, show: () => void): void {
  act(() => {
    dismiss()
    if (gap === 0) {
      show()
    }
  })
  if (gap > 0) {
    elapse(gap)
    act(show)
  }
  elapse(1000)
}

describe('reissuing a toast id while its dismissal is in flight', () => {
  it.each(GAPS)('shows the new toast %ims after toast.dismiss', (gap) => {
    const dismissed: string[] = []
    act(
      () =>
        void toast('first', {
          id: ID,
          duration: Infinity,
          onDismiss: () => dismissed.push('first')
        })
    )
    elapse(100)
    expect(screen.queryByText('first')).not.toBeNull()

    reissueAfter(
      gap,
      () => toast.dismiss(ID),
      () =>
        void toast('second', {
          id: ID,
          duration: Infinity,
          onDismiss: () => dismissed.push('second')
        })
    )

    expect(screen.queryByText('first')).toBeNull()
    expect(screen.queryByText('second')).not.toBeNull()
    // The dismissal belongs to the first toast; running the second's onDismiss would settle it unseen.
    expect(dismissed).toEqual(['first'])
  })

  it.each(GAPS)('shows the new toast %ims after the user closes it', (gap) => {
    act(() => void toast.info('first', { id: ID, duration: Infinity }))
    elapse(100)

    reissueAfter(
      gap,
      () => screen.getByRole('button', { name: 'Close toast' }).click(),
      () => void toast.info('second', { id: ID, duration: Infinity })
    )

    expect(screen.queryByText('second')).not.toBeNull()
  })

  it('still updates a live toast in place', () => {
    act(() => void toast('first', { id: ID, duration: Infinity }))
    elapse(100)
    const node = screen.getByText('first').closest('[data-sonner-toast]')

    act(() => void toast('second', { id: ID, duration: Infinity }))
    elapse(100)

    expect(screen.getByText('second').closest('[data-sonner-toast]')).toBe(node)
  })
})
