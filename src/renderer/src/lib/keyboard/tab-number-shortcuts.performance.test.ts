// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { BrowserWorkspace } from '../../../../shared/browser/workspaces/browser-workspace-types'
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
  useAppStore.setState(useAppStore.getInitialState(), true)
  const target = 'wt-target'
  // The target is last, so any walk of every workspace or file grows with the count.
  const ids = [...Array.from({ length: otherWorkspaces }, (_, i) => `wt-${i}`), target]
  const unified = Object.fromEntries(
    ids.map((id) => [
      id,
      [tab(id, `${id}-file`, 'editor', `${id}/a.md`), tab(id, `${id}-web`, 'browser', `${id}-web`)]
    ])
  )
  let fileVisits = 0
  const openFiles: OpenFile[] = ids.map((id) => ({
    get id() {
      fileVisits++
      return `${id}/a.md`
    },
    filePath: `/${id}/a.md`,
    relativePath: 'a.md',
    worktreeId: id,
    language: 'markdown',
    isDirty: false,
    mode: 'edit'
  }))
  const browserTabsByWorktree: Record<string, BrowserWorkspace[]> = Object.fromEntries(
    ids.map((id) => [
      id,
      [
        {
          id: `${id}-web`,
          worktreeId: id,
          url: 'about:blank',
          title: 'Blank',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0
        }
      ]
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
    browserTabsByWorktree,
    openFiles
  })
  // Tab rendering builds the shared id index; the shortcut itself must not walk the list.
  openFileIndex(openFiles)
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
    expect(small).toMatchObject({ activations: 1, active: expected })
    expect(small.fileVisits).toBeLessThanOrEqual(1)
    expect(large).toEqual(small)
  }
)
