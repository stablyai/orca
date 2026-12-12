import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'

const guide = {
  filePath: '/repo/docs/guide.md',
  relativePath: 'docs/guide.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  mode: 'edit' as const
}

function requireId(id: string | null | undefined, label: string): string {
  if (!id) {
    throw new Error(`missing ${label}`)
  }
  return id
}

it('reopens into the surviving tab after the closed tab’s split group collapsed', () => {
  const store = createEditorTabsStore()
  store.getState().openFile(guide)
  const leftGroupId = requireId(store.getState().groupsByWorktree['wt-1']?.[0]?.id, 'left group')
  const rightGroupId = requireId(
    store.getState().createEmptySplitGroup('wt-1', leftGroupId, 'right', { activate: true }),
    'right group'
  )
  store.getState().openFile(guide, { targetGroupId: rightGroupId })
  const rightTabId = requireId(
    store.getState().unifiedTabsByWorktree['wt-1']?.find((tab) => tab.groupId === rightGroupId)?.id,
    'right tab'
  )
  store.getState().closeUnifiedTab(rightTabId)
  expect(store.getState().groupsByWorktree['wt-1']?.map((group) => group.id)).toEqual([leftGroupId])

  expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)

  const tabs = store.getState().unifiedTabsByWorktree['wt-1'] ?? []
  expect(tabs.map((tab) => [tab.groupId, tab.entityId])).toEqual([[leftGroupId, guide.filePath]])
  expect(store.getState().groupsByWorktree['wt-1']?.[0]?.activeTabId).toBe(tabs[0]?.id)
})
