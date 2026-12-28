import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import {
  applyWorkspaceStatusShortcut,
  resolveDoneWorkspaceStatusId,
  resolveSidebarStatusShortcutTargets
} from './sidebar-workspace-status-shortcut'

describe('sidebar-workspace-status-shortcut', () => {
  it('prefers selectedWorktrees and falls back to focusedWorktree', () => {
    const a = { id: 'wt-a', hostId: 'local' }
    const b = { id: 'wt-b', hostId: 'remote-1' }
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
    expect(resolveDoneWorkspaceStatusId([{ id: 'open', label: 'Open' }])).toBeNull()
  })

  it('passes host-qualified draggedCopies to moveWorktreesToStatus for single and batch targets', () => {
    const localCopy = { id: 'wt-a', hostId: 'local' }
    const remoteCopy = { id: 'wt-a', hostId: 'ssh-host' }
    const moveWorktreesToStatus = vi.fn()

    expect(
      applyWorkspaceStatusShortcut({
        targets: [],
        statusId: 'completed',
        onMoveWorktreesToStatus: moveWorktreesToStatus
      })
    ).toBe(false)
    expect(moveWorktreesToStatus).not.toHaveBeenCalled()

    expect(
      applyWorkspaceStatusShortcut({
        targets: [remoteCopy],
        statusId: 'completed',
        onMoveWorktreesToStatus: moveWorktreesToStatus
      })
    ).toBe(true)
    expect(moveWorktreesToStatus).toHaveBeenCalledWith(['wt-a'], 'completed', [
      { id: 'wt-a', hostId: 'ssh-host' }
    ])

    expect(
      applyWorkspaceStatusShortcut({
        targets: [localCopy, remoteCopy],
        statusId: 'in-review',
        onMoveWorktreesToStatus: moveWorktreesToStatus
      })
    ).toBe(true)
    expect(moveWorktreesToStatus).toHaveBeenCalledWith(['wt-a', 'wt-a'], 'in-review', [
      { id: 'wt-a', hostId: 'local' },
      { id: 'wt-a', hostId: 'ssh-host' }
    ])
  })
})
