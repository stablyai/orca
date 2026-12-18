// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { create } from 'zustand'
import { useAppStore } from '@/store'
import { AppStateViewContext } from '@/store/retained-views/app-state-view'
import { useWorkspaceCopyStatus } from './use-workspace-copy-status'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('does not trust a twin’s Git status when a retained copy acquires its slot', () => {
  const worktreeId = 'repo::/copy'
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'runtime:other',
    gitStatusHeadByWorktree: { [worktreeId]: 'other-before' }
  })
  const frozen = create(() => useAppStore.getState())
  let known = false
  function Probe(): null {
    known = useWorkspaceCopyStatus({
      worktreeId,
      worktreePath: '/copy',
      hostId: 'local',
      open: false,
      refreshOnOpen: false
    }).statusKnown
    return null
  }
  const view = (active: boolean) => (
    <AppStateViewContext.Provider value={active ? null : frozen}>
      <Probe />
    </AppStateViewContext.Provider>
  )
  const { rerender } = render(view(true))
  rerender(view(false))
  act(() => useAppStore.setState({ gitStatusHeadByWorktree: { [worktreeId]: 'other-after' } }))
  act(() => useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' }))
  rerender(view(true))
  expect(known).toBe(false)
  act(() => useAppStore.setState({ gitStatusHeadByWorktree: { [worktreeId]: 'local' } }))
  expect(known).toBe(true)
})
