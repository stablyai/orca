// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { activateTabNumberShortcut } from './tab-number-shortcuts'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function tab(
  worktreeId: string,
  id: string,
  contentType: Tab['contentType'],
  entityId: string
): Tab {
  return {
    id,
    entityId,
    groupId: `${worktreeId}-group`,
    worktreeId,
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function measure(otherWorkspaces: number, index: number) {
  const target = 'wt-target'
  const ids = [target, ...Array.from({ length: otherWorkspaces }, (_, i) => `wt-${i}`)]
  const unified = Object.fromEntries(
    ids.map((id) => [
      id,
      [tab(id, `${id}-file`, 'editor', `${id}/a.md`), tab(id, `${id}-web`, 'browser', `${id}-web`)]
    ])
  )
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: target,
    unifiedTabsByWorktree: unified,
    groupsByWorktree: Object.fromEntries(
      ids.map((id) => [
        id,
        [
          {
            id: `${id}-group`,
            worktreeId: id,
            activeTabId: `${id}-file`,
            tabOrder: [`${id}-file`, `${id}-web`]
          }
        ]
      ])
    ),
    activeGroupIdByWorktree: Object.fromEntries(ids.map((id) => [id, `${id}-group`])),
    browserTabsByWorktree: Object.fromEntries(
      ids.map((id) => [id, [{ id: `${id}-web`, worktreeId: id, activePageId: null }]])
    ) as never,
    openFiles: ids.map((id) => ({ id: `${id}/a.md`, worktreeId: id })) as never
  })
  const activateTab = useAppStore.getState().activateTab
  let activations = 0
  useAppStore.setState({
    activateTab: (...args) => {
      activations++
      activateTab(...args)
    }
  })
  activateTabNumberShortcut(index)
  const group = useAppStore.getState().groupsByWorktree[target][0]
  return { activations, active: group.activeTabId }
}

it.each([
  [1, 'wt-target-web'],
  [0, 'wt-target-file']
])('selects tab %i with one activation at any workspace count', (index, expected) => {
  const small = measure(10, index)
  const large = measure(100, index)
  expect(small).toEqual({ activations: 1, active: expected })
  expect(large).toEqual(small)
})
