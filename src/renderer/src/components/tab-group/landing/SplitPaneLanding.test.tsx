// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SplitPaneLanding } from './SplitPaneLanding'

afterEach(cleanup)

function renderLanding(onClosePane?: () => void) {
  return render(
    <TooltipProvider>
      <SplitPaneLanding worktreeId="wt" groupId="g" autoFocus onClosePane={onClosePane} />
    </TooltipProvider>
  )
}

describe('SplitPaneLanding close pane control', () => {
  it('renders an icon-only Close pane button inside the search header and no text below the card', () => {
    renderLanding(vi.fn())

    const header = document.querySelector('[data-cmdk-input-wrapper]')
    expect(header).not.toBeNull()

    const closeButton = screen.getByRole('button', { name: 'Close pane' })
    expect(header?.contains(closeButton)).toBe(true)
    expect(closeButton.textContent?.trim()).toBe('')
    expect(screen.queryByText('Close pane')).toBeNull()
  })

  it('omits the Close pane button when onClosePane is absent', () => {
    renderLanding(undefined)
    expect(screen.queryByRole('button', { name: 'Close pane' })).toBeNull()
  })

  it('activates Close pane on click, Enter, and Space', () => {
    const onClosePane = vi.fn()
    renderLanding(onClosePane)

    const closeButton = screen.getByRole('button', { name: 'Close pane' })
    fireEvent.click(closeButton)
    expect(onClosePane).toHaveBeenCalledTimes(1)

    closeButton.focus()
    fireEvent.keyDown(closeButton, { key: 'Enter' })
    expect(onClosePane).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(closeButton, { key: ' ' })
    expect(onClosePane).toHaveBeenCalledTimes(3)
  })

  it('preserves Escape clearing the search query without altering close behavior', () => {
    const onClosePane = vi.fn()
    renderLanding(onClosePane)

    const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
    expect(input).not.toBeNull()

    fireEvent.change(input!, { target: { value: 'mar' } })
    expect(input!.value).toBe('mar')

    fireEvent.keyDown(input!, { key: 'Escape' })
    expect(input!.value).toBe('')
    expect(onClosePane).not.toHaveBeenCalled()
  })
})
