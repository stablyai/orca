import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createFloatingTerminalPanelFocusSelector } from './floating-terminal-panel-inputs'

it('keeps the same closed focus snapshot without reading tab buckets or open files', () => {
  const groupId = 'scratch-group'
  const tab: Tab = {
    id: 'note-tab',
    entityId: 'note.md',
    worktreeId,
    groupId,
    contentType: 'editor',
    label: 'note.md',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  const state = {
    ...useAppStore.getInitialState(),
    groupsByWorktree: {
      [worktreeId]: [{ id: groupId, worktreeId, activeTabId: tab.id, tabOrder: [tab.id] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [tab] }
  }
  const select = createFloatingTerminalPanelFocusSelector()
  expect(select(state, true, groupId)).toMatchObject({
    activeTabId: 'note-tab',
    activeTabEntityId: 'note.md',
    activeTabContentType: 'editor'
  })

  const reads: PropertyKey[] = []
  const observeReads = (snapshot: typeof state) =>
    new Proxy(snapshot, {
      get(target, key: keyof typeof state) {
        if (key === 'openFiles' || key === 'groupsByWorktree' || key === 'unifiedTabsByWorktree') {
          reads.push(key)
        }
        return target[key]
      }
    })
  const closed = select(observeReads(state), false, groupId)
  const updatedTabs = {
    ...state,
    unifiedTabsByWorktree: { [worktreeId]: [{ ...tab, label: 'Renamed' }] }
  }
  expect(select(observeReads(updatedTabs), false, groupId)).toBe(closed)
  expect(select(observeReads({ ...updatedTabs, openFiles: [] }), false, groupId)).toBe(closed)
  expect(reads).toEqual([])
  expect(closed).toEqual({})
})
