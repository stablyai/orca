// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFolderWorkspaceOrder } from './use-folder-workspace-order'

// STA-34444: #81169 retried the entire list on every settled epoch even in Name order.
it('does not retry the worktree list render for a settled epoch in Name order', () => {
  const folders = [
    makeFolderWorkspace({ id: 'b', name: 'B' }),
    makeFolderWorkspace({ id: 'a', name: 'A' })
  ]
  let attempts = 0
  const { unmount } = renderHook(() => {
    attempts++
    // The worktree sort still subscribes to this epoch in the same component.
    useAppStoreKey('settledSortEpoch')
    return useFolderWorkspaceOrder(folders, 'name')
  })
  try {
    attempts = 0
    act(() => {
      useAppStore.setState((state) => ({
        sortEpoch: state.sortEpoch + 1,
        settledSortEpoch: state.sortEpoch + 1
      }))
    })
    expect(attempts).toBe(1)
  } finally {
    unmount()
    useAppStore.setState(useAppStore.getInitialState(), true)
  }
})
