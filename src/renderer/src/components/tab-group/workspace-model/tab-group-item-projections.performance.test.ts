// @vitest-environment happy-dom
// Guards #57224's per-split projection amplification before more tab strips mount.
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../../store/types'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { ConfirmationDialogContext } from '../../dismiss/confirmation/confirmation-dialog-context'
import { useTabGroupWorkspaceModel } from './useTabGroupWorkspaceModel'

type TabState = Pick<
  AppState,
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'tabsByWorktree'
  | 'browserTabsByWorktree'
  | 'openFiles'
  | 'expandedPaneByTabId'
>

const { store } = await vi.hoisted(async () => {
  const { create } = await import('zustand')
  return {
    store: create<TabState>(() => ({
      groupsByWorktree: {},
      unifiedTabsByWorktree: {},
      tabsByWorktree: {},
      browserTabsByWorktree: {},
      openFiles: [],
      expandedPaneByTabId: {}
    }))
  }
})
vi.mock('../../../store/index', () => ({ useAppStore: store }))
afterEach(cleanup)

const worktreeId = 'workspace'
const placement = { worktreeId, color: null, sortOrder: 0, createdAt: 0 }

function mountGroup(groupId: string) {
  return renderHook(() => useTabGroupWorkspaceModel({ worktreeId, groupId }), {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(ConfirmationDialogContext.Provider, { value: async () => false }, children)
  }).result
}

function countBucketReads<T>(rows: T[]) {
  let reads = 0
  const bucket = [...rows]
  for (const [index, row] of rows.entries()) {
    Object.defineProperty(bucket, index, {
      get() {
        reads++
        return row
      }
    })
  }
  return { bucket, reads: () => reads }
}

const browser: BrowserWorkspace = {
  id: 'site',
  worktreeId,
  title: 'Site',
  url: 'https://example.com',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 0
}

const file: OpenFile = {
  id: 'doc',
  worktreeId,
  filePath: '/workspace/doc.md',
  relativePath: 'doc.md',
  language: 'markdown',
  isDirty: false,
  isPreview: false,
  mode: 'edit'
}

function terminalTabs(count: number): { tabs: Tab[]; terminals: TerminalTab[] } {
  return {
    tabs: Array.from({ length: count }, (_, index) => ({
      ...placement,
      id: `tab-${index}`,
      entityId: `terminal-${index}`,
      groupId: `group-${index}`,
      contentType: 'terminal',
      label: 'Shell',
      customLabel: null
    })),
    terminals: Array.from({ length: count }, (_, index) => ({
      ...placement,
      id: `terminal-${index}`,
      ptyId: `pty-${index}`,
      title: 'Shell',
      customTitle: null,
      shellOverride: 'zsh'
    }))
  }
}

it.each([
  { groupCount: 8, unifiedReads: 9, terminalReads: 8 },
  { groupCount: 80, unifiedReads: 81, terminalReads: 80 }
])(
  'traverses each bucket once across $groupCount splits and reuses untouched group slices',
  ({ groupCount, unifiedReads, terminalReads }) => {
    const { tabs, terminals } = terminalTabs(groupCount)
    tabs.push({
      ...tabs[0],
      id: 'browser-tab',
      contentType: 'browser',
      entityId: 'site',
      label: 'Site'
    })
    const groups = Array.from({ length: groupCount }, (_, index) => ({
      id: `group-${index}`,
      worktreeId,
      activeTabId: `tab-${index}`,
      tabOrder: index === 0 ? ['browser-tab', 'tab-0'] : [`tab-${index}`]
    }))
    const publish = (
      nextTabs: Tab[],
      nextTerminals: TerminalTab[],
      nextBrowser: BrowserWorkspace
    ) => {
      const unified = countBucketReads(nextTabs)
      const terminal = countBucketReads(nextTerminals)
      const browsers = countBucketReads([nextBrowser])
      store.setState(
        {
          groupsByWorktree: { [worktreeId]: groups },
          unifiedTabsByWorktree: { [worktreeId]: unified.bucket },
          tabsByWorktree: { [worktreeId]: terminal.bucket },
          browserTabsByWorktree: { [worktreeId]: browsers.bucket },
          openFiles: [],
          expandedPaneByTabId: {}
        },
        true
      )
      return [unified.reads, terminal.reads, browsers.reads]
    }

    const initialReads = publish(tabs, terminals, browser)
    const [first, second] = groups.map(({ id }) => mountGroup(id))
    expect(initialReads.map((read) => read())).toEqual([unifiedReads, terminalReads, 1])
    expect(first.current).toMatchObject({
      activeTab: { id: 'tab-0' },
      terminalTabs: [
        {
          id: 'terminal-0',
          unifiedTabId: 'tab-0',
          ptyId: 'pty-0',
          title: 'Shell',
          shellOverride: 'zsh'
        }
      ],
      browserItems: [{ id: 'site', tabId: 'browser-tab', url: 'https://example.com' }],
      tabBarOrder: ['site', 'terminal-0']
    })

    const previousGroupTabs = second.current.groupTabs
    let changedReads: (() => number)[] = []
    act(() => {
      changedReads = publish(
        [{ ...tabs[0], label: 'Renamed' }, ...tabs.slice(1)],
        [{ ...terminals[0], ptyId: 'new-pty' }, ...terminals.slice(1)],
        { ...browser, title: 'New page' }
      )
    })
    expect(changedReads.map((read) => read())).toEqual([unifiedReads, terminalReads, 1])
    expect(initialReads.map((read) => read())).toEqual([unifiedReads, terminalReads, 1])
    expect(second.current.groupTabs).toBe(previousGroupTabs)
    expect(first.current.terminalTabs[0]).toMatchObject({ title: 'Renamed', ptyId: 'new-pty' })
    expect(first.current.browserItems[0].title).toBe('New page')
  }
)

it('skips openFiles in a terminal-only group and resumes editor projection when a file tab appears', () => {
  const { tabs, terminals } = terminalTabs(1)
  let fileReads = 0
  const publish = (unifiedTabs: Tab[], openFiles: OpenFile[]) => {
    const state: TabState = {
      ...store.getInitialState(),
      unifiedTabsByWorktree: { [worktreeId]: unifiedTabs },
      tabsByWorktree: { [worktreeId]: terminals },
      openFiles
    }
    const snapshot = new Proxy(state, {
      get(target, key: keyof TabState) {
        if (key === 'openFiles') {
          fileReads++
        }
        return target[key]
      }
    })
    store.setState(snapshot, true)
  }
  publish(tabs, [file])
  const result = mountGroup('group-0')
  const emptyItems = result.current.editorItems
  act(() => publish(tabs, [{ ...file, isDirty: true }]))
  expect(fileReads).toBe(0)
  expect(result.current.editorItems).toBe(emptyItems)
  expect(emptyItems).toEqual([])

  const editor: Tab = {
    ...tabs[0],
    id: 'editor-tab',
    entityId: 'doc',
    label: 'doc.md',
    contentType: 'editor',
    isPreview: true
  }
  const mixed = [...tabs, editor]
  act(() => publish(mixed, [file]))
  expect(result.current.editorItems).toMatchObject([
    { id: 'doc', tabId: 'editor-tab', isPreview: true, isDirty: false }
  ])
  act(() => publish(mixed, [{ ...file, isDirty: true }]))
  expect(result.current.editorItems).toMatchObject([{ isDirty: true }])
  act(() => publish(tabs, [file]))
  expect(result.current.editorItems).toBe(emptyItems)
})
