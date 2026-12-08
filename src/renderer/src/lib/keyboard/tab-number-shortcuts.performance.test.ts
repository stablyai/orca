// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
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
  let fileVisits = 0
  const openFiles = new Proxy(
    ids.map((id) => ({ id: `${id}/a.md`, worktreeId: id })),
    {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          fileVisits++
        }
        return Reflect.get(target, key, receiver)
      }
    }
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
    openFiles: openFiles as never
  })
  // Tab rendering builds the shared id index; the shortcut itself must not walk the list.
  openFileIndex(openFiles as never)
  fileVisits = 0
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
  return { activations, fileVisits, active: group.activeTabId }
}

it.each([
  [1, 'wt-target-web'],
  [0, 'wt-target-file']
])(
  'selects tab %i with one activation and no open-file walk at any workspace count',
  (index, expected) => {
    const small = measure(10, index)
    const large = measure(100, index)
    expect(small).toEqual({ activations: 1, fileVisits: 0, active: expected })
    expect(large).toEqual(small)
  }
)
