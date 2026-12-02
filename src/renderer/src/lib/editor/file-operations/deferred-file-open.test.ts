import { expect, it } from 'vitest'
import { emptySplitGroup } from '@/store/slices/tabs/tabs-group-actions'
import { captureDeferredEditorOpen } from './deferred-file-open'

it('preserves an open promoted during lookup without displacing newer selection', () => {
  const group = { ...emptySplitGroup('worktree', 'group'), activeTabId: 'first' }
  const state = {
    activeWorktreeId: 'worktree',
    activeGroupIdByWorktree: { worktree: 'group' },
    groupsByWorktree: { worktree: [group] },
    layoutByWorktree: {},
    unifiedTabsByWorktree: {}
  }
  const settle = captureDeferredEditorOpen(state, 'worktree', { preview: true, focusEditor: true })
  const later = { ...state, groupsByWorktree: { worktree: [{ ...group, activeTabId: 'other' }] } }

  expect(settle(later)).toBeNull()
  expect(settle(later, false)).toEqual({
    targetGroupId: 'group',
    preview: false,
    selection: 'none',
    focusEditor: false
  })
})
