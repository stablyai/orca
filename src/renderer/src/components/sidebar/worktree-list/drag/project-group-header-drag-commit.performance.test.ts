import { expect, it } from 'vitest'
import { commitProjectGroupHeaderDragDrop } from './project-group-header-drag-commit'
import {
  getProjectGroupTabOrderUpdates,
  type ProjectGroupTabOrderUpdate
} from './project-group-header-drop'

// #77071 guards against the full catalog scan per changed sibling introduced in #76926.
it('publishes all changed sibling ranks together for one optimistic catalog pass', () => {
  const ids = ['a', 'b', 'c', 'd']
  const groups = new Map(ids.map((id, tabOrder) => [id, { parentGroupId: 'parent', tabOrder }]))
  const batches: (readonly ProjectGroupTabOrderUpdate[])[] = []
  commitProjectGroupHeaderDragDrop({
    session: { groupId: 'a', sidebarProjectGroupHeaderIds: ids },
    sidebarDropIndex: 3,
    onCommitHeaderOrder: (orderedIds, draggedId) =>
      batches.push(getProjectGroupTabOrderUpdates(orderedIds, draggedId, groups))
  })
  expect(batches).toEqual([
    [
      { groupId: 'b', tabOrder: 0 },
      { groupId: 'c', tabOrder: 1 },
      { groupId: 'a', tabOrder: 2 }
    ]
  ])
})
