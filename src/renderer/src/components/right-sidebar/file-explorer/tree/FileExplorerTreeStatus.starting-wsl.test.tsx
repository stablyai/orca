// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FileExplorerStartingWslDistro,
  FileExplorerTreeStatus,
  STARTING_WSL_DISTRO_DELAY_MS
} from './FileExplorerTreeStatus'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('FileExplorerTreeStatus while a switch starts a WSL distro', () => {
  it('names the distro next to the spinner only once the read has waited', () => {
    const view = render(
      <FileExplorerTreeStatus isLoading error={null} isEmpty startingWslDistro="orca-qa-g2" />
    )
    // A running distro's quick read ends before this; nothing may flash or shift.
    act(() => vi.advanceTimersByTime(STARTING_WSL_DISTRO_DELAY_MS - 1))
    expect(view.queryByRole('status')).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(view.getByRole('status').textContent).toBe('Starting orca-qa-g2…')
  })

  it('mounts no strip above a shown tree before the delay, so rows do not shift', () => {
    const view = render(<FileExplorerStartingWslDistro distro="orca-qa-g2" strip />)
    expect(view.container.childElementCount).toBe(0)
    act(() => vi.advanceTimersByTime(STARTING_WSL_DISTRO_DELAY_MS))
    expect(view.container.childElementCount).toBe(1)
  })

  it('shows only the spinner for an ordinary load', () => {
    const view = render(<FileExplorerTreeStatus isLoading error={null} isEmpty />)
    act(() => vi.advanceTimersByTime(STARTING_WSL_DISTRO_DELAY_MS))
    expect(view.queryByRole('status')).toBeNull()
  })
})
