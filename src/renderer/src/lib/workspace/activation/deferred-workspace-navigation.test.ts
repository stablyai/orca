import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { jumpToWorktreeIndexFromShortcut } from '@/hooks/app-commands/workspace-shortcut-ipc-bridge'
import { setVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { beginWorkspaceNavigation } from './deferred-workspace-navigation'
import { loadWorktreeActivation } from './lazy-worktree-activation'

afterEach(() => {
  setVisibleWorktreeShortcutTargets(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('a workspace digit waiting on activation cannot leave Settings or seed a terminal', async () => {
  useAppStore.setState({
    activeView: 'terminal',
    worktreesByRepo: { repo: [makeWorktree({ id: 'repo::/a', repoId: 'repo' })] }
  })
  setVisibleWorktreeShortcutTargets([{ id: 'repo::/a', executionHostId: 'local' }])
  jumpToWorktreeIndexFromShortcut(0)
  useAppStore.setState({ activeView: 'settings' })
  await loadWorktreeActivation()
  const current = useAppStore.getState()
  expect(current.activeView).toBe('settings')
  expect(current.activeWorktreeId).toBeNull()
  expect(current.tabsByWorktree['repo::/a']).toBeUndefined()
})

it('a round trip through a twin host invalidates the original reveal', () => {
  useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
  const current = beginWorkspaceNavigation()
  useAppStore.setState({ activeWorkspaceExecutionHostId: 'runtime:other' })
  useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
  expect(current()).toBe(false)
})
