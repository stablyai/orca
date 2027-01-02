import { beforeEach, describe, expect, it, vi } from 'vitest'

const { toastInfoMock, toastDismissMock } = vi.hoisted(() => ({
  toastInfoMock: vi.fn(),
  toastDismissMock: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: {
    info: toastInfoMock,
    dismiss: toastDismissMock
  }
}))

import { useAppStore } from '@/store'
import { switchListSortToManualAfterDrop } from './manual-sort-switch-toast'

describe('switchListSortToManualAfterDrop', () => {
  beforeEach(() => {
    toastInfoMock.mockClear()
    toastDismissMock.mockClear()
    useAppStore.setState({
      sortBy: 'recent',
      switchToManualSortOnDrag: true
    })
  })

  it('switches to manual and shows the toast when switchToManualSortOnDrag is true', () => {
    const setSortBy = vi.fn((sortBy: 'recent' | 'manual') => {
      useAppStore.setState({ sortBy })
    })

    switchListSortToManualAfterDrop({
      toastId: 'test-toast',
      selectSortBy: (state) => state.sortBy as 'recent' | 'manual',
      setSortBy,
      labelOf: (sortBy) => (sortBy === 'recent' ? 'Recent' : undefined),
      description: 'Manual keeps items where you drop them.'
    })

    expect(setSortBy).toHaveBeenCalledWith('manual')
    expect(useAppStore.getState().sortBy).toBe('manual')
    expect(toastInfoMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the current sort and skips the toast when switchToManualSortOnDrag is false', () => {
    useAppStore.setState({ switchToManualSortOnDrag: false })
    const setSortBy = vi.fn()

    switchListSortToManualAfterDrop({
      toastId: 'test-toast',
      selectSortBy: (state) => state.sortBy as 'recent' | 'manual',
      setSortBy,
      labelOf: (sortBy) => (sortBy === 'recent' ? 'Recent' : undefined),
      description: 'Manual keeps items where you drop them.'
    })

    expect(setSortBy).not.toHaveBeenCalled()
    expect(useAppStore.getState().sortBy).toBe('recent')
    expect(toastInfoMock).not.toHaveBeenCalled()
  })

  it('does nothing when the list is already in manual sort', () => {
    useAppStore.setState({ sortBy: 'manual' })
    const setSortBy = vi.fn()

    switchListSortToManualAfterDrop({
      toastId: 'test-toast',
      selectSortBy: (state) => state.sortBy as 'recent' | 'manual',
      setSortBy,
      labelOf: () => undefined,
      description: 'Manual keeps items where you drop them.'
    })

    expect(setSortBy).not.toHaveBeenCalled()
    expect(toastInfoMock).not.toHaveBeenCalled()
  })
})
