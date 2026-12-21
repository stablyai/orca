import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { listTerminalJumpTargets, jumpToTerminal } from './plugin-terminal-jump'

it('does not redirect a listed target to a replacement PTY under the same tab id', () => {
  const before = useAppStore.getState()
  const worktreeId = 'repo::/sample'
  const groupId = 'group'
  const id = 'tab'
  const tab = makeTab({ id, worktreeId, ptyId: 'old', pendingActivationSpawn: true })
  try {
    useAppStore.setState({
      worktreesByRepo: {
        repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local' })]
      },
      groupsByWorktree: {
        [worktreeId]: [makeTabGroup({ id: groupId, worktreeId, tabOrder: [id] })]
      },
      unifiedTabsByWorktree: { [worktreeId]: [makeUnifiedTab({ id, groupId, worktreeId })] },
      tabsByWorktree: { [worktreeId]: [tab] },
      ptyIdsByTabId: { [id]: ['old'] }
    })
    const [{ targetId }] = listTerminalJumpTargets().targets
    useAppStore.setState({
      tabsByWorktree: { [worktreeId]: [{ ...tab, ptyId: 'new' }] },
      ptyIdsByTabId: { [id]: ['new'] }
    })
    expect(jumpToTerminal(targetId)).toBe(false)
    expect(listTerminalJumpTargets().targets[0].targetId).not.toBe(targetId)
  } finally {
    useAppStore.setState(before, true)
  }
})
