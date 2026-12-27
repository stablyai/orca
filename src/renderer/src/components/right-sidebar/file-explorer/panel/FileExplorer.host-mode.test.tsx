// @vitest-environment happy-dom

import { act, useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  hostActive: false,
  setHostActive: (_active: boolean) => {},
  treeMounts: 0,
  treeUnmounts: 0,
  treeRenders: 0,
  enter: () => {},
  exit: () => {},
  searchOpenFocusedField: new Array<boolean>()
}))

const state = {
  fileSearchStateByWorktree: {},
  activeWorktreeId: 'wt-1',
  expandedDirs: {},
  collapseAllDirs: () => {},
  activeFileId: null,
  openFiles: [],
  rightSidebarOpen: true,
  showDotfilesByWorktree: {},
  toggleShowDotfilesForWorktree: () => {},
  explorerDisplayRootByWorktree: {},
  runtimeEnvironments: [],
  repos: []
}

vi.mock('@/store', () => ({
  useAppStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state,
    subscribe: () => () => {}
  })
}))
vi.mock('@/store/workspaces/selection/use-selected-worktree', () => ({
  useActiveWorktree: () => ({ id: 'wt-1', repoId: 'repo-1', path: '/home/allen/codes' })
}))
vi.mock('@/store/repos/use-repository-catalog', () => ({ useRepoById: () => null }))
vi.mock('../tree/FileExplorerFilesTreePane', () => ({
  FileExplorerFilesTreePane: () => {
    h.treeRenders += 1
    useEffect(() => {
      h.treeMounts += 1
      return () => {
        h.treeUnmounts += 1
      }
    }, [])
    return <div data-testid="tree" />
  }
}))
vi.mock('./FileExplorerToolbar', () => ({
  FileExplorerToolbar: ({
    hostMode,
    searchOpen,
    onToggleSearch
  }: {
    hostMode: { onToggle: () => void }
    searchOpen: boolean
    onToggleSearch: () => void
  }) => (
    <>
      <button type="button" data-testid="host-toggle" onClick={hostMode.onToggle} />
      <button
        type="button"
        data-testid="search-toggle"
        aria-expanded={searchOpen}
        onClick={onToggleSearch}
      />
    </>
  )
}))
vi.mock('../host-mode/FileExplorerHostBar', () => ({
  FileExplorerHostBar: () => <div data-testid="host-bar" />
}))
vi.mock('../host-mode/FileExplorerHostList', () => ({
  FileExplorerHostList: () => <div data-testid="host-list" />
}))
vi.mock('./FileExplorerBackgroundMenu', () => ({ FileExplorerBackgroundMenu: () => null }))
vi.mock('../combined-search/FileExplorerSearchPane', () => ({
  FileExplorerSearchPane: ({
    tree,
    controlRef
  }: {
    tree: ReactNode
    controlRef: Ref<{ clear: () => void; open: () => void }>
  }) => {
    const inputRef = useRef<HTMLInputElement>(null)
    useImperativeHandle(controlRef, () => ({
      clear: () => {},
      open: () => {
        inputRef.current?.focus()
        h.searchOpenFocusedField.push(document.activeElement === inputRef.current)
      }
    }))
    return (
      <>
        <input ref={inputRef} aria-label="Search files" />
        {tree}
      </>
    )
  }
}))
vi.mock('../combined-search/use-name-match-row-actions', () => ({
  useNameMatchRowActions: () => ({})
}))
vi.mock('../tree/useFileExplorerTree', () => ({
  useFileExplorerTree: () => ({ dirCache: {}, refreshTree: vi.fn() })
}))
vi.mock('../tree/useFileExplorerVisibleRowProjection', () => ({
  useFileExplorerVisibleRowProjection: () => ({
    rowProjection: { getVisibleCount: () => 0, getRowByPath: () => null },
    ignoredByRelativePath: new Map(),
    showGitIgnoredFiles: false,
    nameFilterExpandedPaths: new Set(),
    toggleGitIgnoredFiles: vi.fn()
  })
}))
vi.mock('./useFileExplorerManualRefresh', () => ({
  useFileExplorerManualRefresh: () => ({
    isRefreshing: false,
    showRefreshSpinner: false,
    handleRefresh: vi.fn()
  })
}))
vi.mock('../selection/useFileExplorerSelection', () => ({
  useFileExplorerSelection: () => ({ selectedPath: null })
}))
vi.mock('../tree/use-file-explorer-tree-pane-state', () => ({
  useFileExplorerTreePaneState: () => ({
    inlineInputState: { inlineInput: null, startNew: vi.fn() },
    rowScrolling: { setExplorerShellRef: vi.fn() },
    dragDrop: { dragSourcePath: null, isNativeDragOver: false },
    deletion: {},
    handlers: {},
    nodeCommands: {}
  })
}))
vi.mock('./use-file-explorer-background-menu', () => ({
  useFileExplorerBackgroundMenu: () => ({
    bgMenuOpen: false,
    setBgMenuOpen: vi.fn(),
    bgMenuPoint: null,
    handleExplorerBackgroundContextMenuCapture: vi.fn(),
    handleExplorerBackgroundDoubleClick: vi.fn()
  })
}))
vi.mock('../navigation/use-file-explorer-scope-transition', () => ({
  useFileExplorerScopeTransition: () => {}
}))
vi.mock('../host-mode/use-file-explorer-host-mode', async () => {
  const { useState } = await import('react')
  return {
    useFileExplorerHostMode: () => {
      const [active, setActive] = useState(h.hostActive)
      h.setHostActive = setActive
      return {
        active,
        enter: () => setActive(true),
        exit: () => setActive(false),
        filterQuery: '',
        setFilterQuery: vi.fn(),
        available: true,
        browser: {}
      }
    }
  }
})

import FileExplorer from './FileExplorer'

let root: Root
let container: HTMLDivElement

async function render(): Promise<void> {
  await act(async () => {
    root.render(<FileExplorer key="explorer" />)
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  h.hostActive = false
  h.treeMounts = 0
  h.treeUnmounts = 0
  h.treeRenders = 0
  h.searchOpenFocusedField = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

describe('FileExplorer Host mode', () => {
  it('overlays the Host list without remounting or re-rendering the tree', async () => {
    await render()
    const rendersBefore = h.treeRenders
    expect(h.treeMounts).toBe(1)
    expect(container.querySelector('[data-testid="host-list"]')).toBeNull()

    for (const active of [true, false, true, false]) {
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-testid="host-toggle"]')?.click()
      )
      expect(container.querySelector('[data-testid="host-list"]') !== null).toBe(active)
    }

    expect(h.treeRenders, 'toggling Host mode does not re-render the Project tree').toBe(
      rendersBefore
    )
    expect(h.treeMounts).toBe(1)
    expect(h.treeUnmounts).toBe(0)
  })

  it('makes the hidden tree inert and swaps in the Host bar and list', async () => {
    h.hostActive = true
    await render()

    const tree = container.querySelector('[data-testid="tree"]')
    expect(tree?.closest('[inert]')).not.toBeNull()
    expect(container.querySelector('[data-testid="host-bar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="host-list"]')).not.toBeNull()
  })

  it('keeps the Project tree and search field interactive until Host mode makes them inert', async () => {
    await render()
    expect(
      container.querySelector('[data-testid="tree"]')?.closest('[inert]'),
      'Project tree is interactive outside Host mode'
    ).toBeNull()
    expect(
      container.querySelector('[data-testid="host-bar"]'),
      'no Host bar outside Host mode'
    ).toBeNull()
    const projectSearch = container.querySelector('input[aria-label="Search files"]')
    expect(projectSearch?.closest('[inert]')).toBeNull()

    await act(async () => h.setHostActive(true))

    expect(projectSearch?.isConnected).toBe(true)
    expect(projectSearch?.closest('[inert]')).not.toBeNull()
  })

  it('leaves Host mode before opening the workspace search it would otherwise cover', async () => {
    h.hostActive = true
    await render()
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="search-toggle"]')
    expect(toggle?.getAttribute('aria-expanded'), 'the hidden search reads as closed').toBe('false')

    await act(async () => toggle?.click())

    expect(container.querySelector('[data-testid="host-list"]')).toBeNull()
    expect(h.searchOpenFocusedField, 'the search field takes focus once uncovered').toEqual([true])
  })
})
