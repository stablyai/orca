import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import {
  applyWorkspaceStatusShortcut,
  resolveDoneWorkspaceStatusId,
  resolveSidebarStatusShortcutTargets
} from './sidebar-workspace-status-shortcut'

describe('sidebar-workspace-status-shortcut', () => {
  it('prefers selectedWorktrees and falls back to focusedWorktree', () => {
    const a = { id: 'wt-a' }
    const b = { id: 'wt-b' }
    expect(
      resolveSidebarStatusShortcutTargets({ selectedWorktrees: [a, b], focusedWorktree: a })
    ).toEqual([a, b])
    expect(
      resolveSidebarStatusShortcutTargets({ selectedWorktrees: [], focusedWorktree: b })
    ).toEqual([b])
    expect(
      resolveSidebarStatusShortcutTargets({ selectedWorktrees: [], focusedWorktree: null })
    ).toEqual([])
  })

  it('resolves Done status id preferring completed then Done label', () => {
    const defaults: WorkspaceStatusDefinition[] = [
      { id: 'todo', label: 'Todo' },
      { id: 'completed', label: 'Done' }
    ]
    expect(resolveDoneWorkspaceStatusId(defaults)).toBe('completed')

    const custom: WorkspaceStatusDefinition[] = [
      { id: 'open', label: 'Open' },
      { id: 'finished', label: ' Done ' }
    ]
    expect(resolveDoneWorkspaceStatusId(custom)).toBe('finished')
    expect(resolveDoneWorkspaceStatusId([{ id: 'open', label: 'Open' }])).toBe('completed')
  })

  it('routes single target to moveWorktreeToStatus and multiple targets to moveWorktreesToStatus', () => {
    const a = { id: 'wt-a' }
    const b = { id: 'wt-b' }
    const single = vi.fn()
    const batch = vi.fn()

    expect(
      applyWorkspaceStatusShortcut({
        targets: [],
        statusId: 'completed',
        onMoveWorktreeToStatus: single,
        onMoveWorktreesToStatus: batch
      })
    ).toBe(false)
    expect(single).not.toHaveBeenCalled()
    expect(batch).not.toHaveBeenCalled()

    expect(
      applyWorkspaceStatusShortcut({
        targets: [a],
        statusId: 'completed',
        onMoveWorktreeToStatus: single,
        onMoveWorktreesToStatus: batch
      })
    ).toBe(true)
    expect(single).toHaveBeenCalledWith('wt-a', 'completed')
    expect(batch).not.toHaveBeenCalled()

    expect(
      applyWorkspaceStatusShortcut({
        targets: [a, b],
        statusId: 'in-review',
        onMoveWorktreeToStatus: single,
        onMoveWorktreesToStatus: batch
      })
    ).toBe(true)
    expect(batch).toHaveBeenCalledWith(['wt-a', 'wt-b'], 'in-review')
  })
})
