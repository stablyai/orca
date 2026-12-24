import { expect, it } from 'vitest'
import { makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../../../shared/workspace/status/workspace-status-defaults'
import { buildWorkspaceKanbanSidebarDropUpdates } from './workspace-kanban-sidebar-drop'

it('keeps a nested card’s saved status when it is dropped in the lane it is shown in', () => {
  const parent = makeWorktree('parent', 'Parent', { workspaceStatus: 'todo' })
  const child = makeWorktree('child', 'Child', { workspaceStatus: 'in-progress' })
  const childKey = getWorktreeHostIdentity(child)
  const drop = (status: string) =>
    buildWorkspaceKanbanSidebarDropUpdates({
      worktreeIds: [child.id],
      status,
      dropIndex: 0,
      // The child is shown in its parent's lane.
      groups: [
        { key: 'todo', worktreeIds: [getWorktreeHostIdentity(parent), childKey] },
        { key: 'in-progress', worktreeIds: [] }
      ],
      rowsFor: { status: () => [child], orderByKey: () => [child] },
      allWorktreeKeys: [getWorktreeHostIdentity(parent), childKey],
      rankByKey: new Map(),
      workspaceStatuses: DEFAULT_WORKSPACE_STATUSES,
      sortBy: 'recent',
      now: 1
    }).updates
  expect(drop('todo').some((entry) => 'workspaceStatus' in entry.updates)).toBe(false)
  expect(drop('in-review')).toEqual([
    expect.objectContaining({ worktreeId: 'child', updates: { workspaceStatus: 'in-review' } })
  ])
})
