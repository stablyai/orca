import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { resolveEditorOpenTargetGroupId } from './editor-open-target-group'

it('keeps files out of a focused terminal split until that split holds files', () => {
  const store = createEditorTabsStore()
  const { activateTab, createEmptySplitGroup, createUnifiedTab, ensureWorktreeRootGroup } =
    store.getState()
  const left = ensureWorktreeRootGroup('wt-1')
  createUnifiedTab('wt-1', 'editor', { entityId: '/repo/left.ts', targetGroupId: left })
  const right = createEmptySplitGroup('wt-1', left, 'right')!
  const terminal = createUnifiedTab('wt-1', 'terminal', { targetGroupId: right })

  expect(resolveEditorOpenTargetGroupId(store.getState(), 'wt-1')).toBe(left)

  createUnifiedTab('wt-1', 'editor', { entityId: '/repo/right.ts', targetGroupId: right })
  activateTab(terminal.id)

  expect(resolveEditorOpenTargetGroupId(store.getState(), 'wt-1')).toBe(right)
})
