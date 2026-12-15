import { afterEach, describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorktreeWithOutcome
} from './worktree-activation'
import { onWorkspaceActivation } from './workspace-activation-signal'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'

function countSignals(activate: () => unknown): { outcome: unknown; signals: number } {
  let signals = 0
  const stop = onWorkspaceActivation(() => {
    signals += 1
  })
  try {
    return { outcome: activate(), signals }
  } finally {
    stop()
  }
}

const missing = { refused: { reason: 'workspace-missing', failureNotified: false } }

// Why: a refused open navigates nowhere, so views waiting on the next navigation (a shared-bot
// click whose host is still connecting) must survive it; an accepted open still ends them.
describe('workspace activation signal', () => {
  const initialWorktreesByRepo = useAppStore.getState().worktreesByRepo
  afterEach(() => useAppStore.setState({ worktreesByRepo: initialWorktreesByRepo }))

  it('stays quiet when a folder workspace open is refused', () => {
    const { outcome, signals } = countSignals(() =>
      activateAndRevealFolderWorkspaceWithOutcome('folder-that-does-not-exist')
    )
    expect(outcome).toEqual(missing)
    expect(signals).toBe(0)
  })

  it('stays quiet when a worktree open is refused', () => {
    const { outcome, signals } = countSignals(() =>
      activateAndRevealWorktreeWithOutcome('worktree-that-does-not-exist')
    )
    expect(outcome).toEqual(missing)
    expect(signals).toBe(0)
  })

  it('signals once when a worktree open is accepted', () => {
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [makeWorktree({ id: 'repo-1::/tmp/wt', repoId: 'repo-1' })] }
    })
    const { outcome, signals } = countSignals(() =>
      activateAndRevealWorktreeWithOutcome('repo-1::/tmp/wt')
    )
    expect(outcome).toHaveProperty('opened')
    expect(signals).toBe(1)
  })

  it('signals once when the floating workspace opens', () => {
    const { outcome, signals } = countSignals(() =>
      activateAndRevealWorktreeWithOutcome(FLOATING_TERMINAL_WORKTREE_ID)
    )
    expect(outcome).toEqual({ opened: { primaryTabId: null } })
    expect(signals).toBe(1)
  })
})
