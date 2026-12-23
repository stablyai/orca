// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import * as filters from '../controls/sidebar-filter-actions'
import { useSidebarListFilters } from './use-sidebar-list-filters'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// PR #71950: an empty Projects sidebar used to evaluate its filter selector on every write.
it('only evaluates the sidebar filters for relevant store writes', () => {
  const select = vi.spyOn(filters, 'selectSidebarFilterState')
  const { result } = renderHook(useSidebarListFilters)
  const initial = result.current.filterState
  select.mockClear()
  act(() => useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 })))
  expect(select).toHaveBeenCalledTimes(0)
  act(() =>
    useAppStore.setState({
      hideWorkspacesFromOtherDevices: !initial.hideWorkspacesFromOtherDevices
    })
  )
  expect(result.current.filterState.hideWorkspacesFromOtherDevices).toBe(
    !initial.hideWorkspacesFromOtherDevices
  )
})
