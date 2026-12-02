import { expect, it } from 'vitest'
import { emptySplitGroup } from '@/store/slices/tabs/tabs-group-actions'
import { captureDeferredEditorOpen } from './deferred-file-open'

it.each([
  { pane: 'the same pane', targetGroupId: 'active' },
  { pane: 'another pane', targetGroupId: 'editor' }
])('keeps a promoted open in $pane without displacing newer selection', ({ targetGroupId }) => {
  const active = { ...emptySplitGroup('worktree', 'active'), activeTabId: 'first' }
  const editor = { ...emptySplitGroup('worktree', 'editor'), activeTabId: 'editor-tab' }
  const state = {
    activeWorktreeId: 'worktree',
    activeGroupIdByWorktree: { worktree: 'active' },
    groupsByWorktree: { worktree: [active, editor] },
    layoutByWorktree: {},
    unifiedTabsByWorktree: {}
  }
  const settle = captureDeferredEditorOpen(state, 'worktree', {
    targetGroupId,
    preview: true,
    focusEditor: true
  })
  const later = {
    ...state,
    groupsByWorktree: { worktree: [{ ...active, activeTabId: 'other' }, editor] }
  }

  expect(settle(later)).toBeNull()
  expect(settle(later, false)).toEqual({
    targetGroupId,
    preview: false,
    selection: 'none',
    focusEditor: false
  })
})
