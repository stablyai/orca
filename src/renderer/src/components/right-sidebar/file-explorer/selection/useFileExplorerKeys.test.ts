// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '../tree/file-explorer-types'
import { shouldPreviewFileExplorerNavigation } from './file-explorer-preview-navigation'
import { resolveMountedEditorAutoFocus } from '@/components/editor/monaco/monaco-view-state-persistence'
import { useFileExplorerKeys } from './useFileExplorerKeys'

const initialStoreState = useAppStore.getState()
const originalUserAgent = navigator.userAgent

function setUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', {
    value,
    configurable: true
  })
}

function buildWorkspaceDom(): {
  shell: HTMLDivElement
  viewport: HTMLDivElement
  rowButton: HTMLButtonElement
  filterInput: HTMLInputElement
  chatPrompt: HTMLDivElement
  terminalTextarea: HTMLTextAreaElement
  editorTextarea: HTMLTextAreaElement
} {
  const shell = document.createElement('div')
  shell.setAttribute('data-orca-explorer-shell', '')
  const filterWrap = document.createElement('div')
  filterWrap.setAttribute('data-ignore-file-explorer-keys', 'true')
  const filterInput = document.createElement('input')
  filterWrap.appendChild(filterInput)
  const viewport = document.createElement('div')
  viewport.tabIndex = -1
  const rowButton = document.createElement('button')
  viewport.appendChild(rowButton)
  shell.append(filterWrap, viewport)

  const chatRoot = document.createElement('div')
  chatRoot.setAttribute('data-native-chat-root', '')
  const chatPrompt = document.createElement('div')
  chatPrompt.setAttribute('data-native-chat-prompt-editor', '')
  chatPrompt.contentEditable = 'true'
  chatRoot.appendChild(chatPrompt)

  const terminalTextarea = document.createElement('textarea')
  terminalTextarea.className = 'xterm-helper-textarea'

  const editorTextarea = document.createElement('textarea')
  editorTextarea.className = 'inputarea'

  document.body.append(shell, chatRoot, terminalTextarea, editorTextarea)
  return {
    shell,
    viewport,
    rowButton,
    filterInput,
    chatPrompt,
    terminalTextarea,
    editorTextarea
  }
}

function renderExplorerKeys(
  container: HTMLDivElement,
  overrides: Partial<Parameters<typeof useFileExplorerKeys>[0]> = {}
) {
  const containerRef = { current: container }
  return renderHook(
    (props: Partial<Parameters<typeof useFileExplorerKeys>[0]>) =>
      useFileExplorerKeys({
        containerRef,
        rowProjection: createFileExplorerRowProjection([]),
        expandedPaths: new Set(),
        canToggleDirectories: true,
        inlineInput: null,
        selectedPaths: new Set(),
        selectedNode: null,
        activateNode: () => {},
        moveSelection: () => {},
        toggleDir: () => {},
        startRename: () => {},
        requestDelete: () => {},
        requestDeleteAll: () => {},
        scrollToIndex: () => {},
        activeWorktreeId: 'wt-1',
        pathOwner: 'unresolved',
        ...props
      }),
    { initialProps: overrides }
  )
}

function dispatchKey(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init
  })
  target.dispatchEvent(event)
  return event
}

describe('useFileExplorerKeys dotfiles shortcut', () => {
  beforeEach(() => {
    useAppStore.setState(initialStoreState, true)
    useAppStore.setState({
      settings: {
        ...(initialStoreState.settings ?? getDefaultSettings('/fixture-home')),
        terminalShortcutPolicy: 'orca-first'
      },
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files',
      activeWorktreeId: 'wt-1',
      showDotfilesByWorktree: {},
      keybindings: {}
    })
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    setUserAgent(originalUserAgent)
    vi.restoreAllMocks()
  })

  it('toggles per-worktree dotfiles only when the explorer is focused and swallows repeats', () => {
    const { shell, viewport, rowButton, chatPrompt, terminalTextarea, editorTextarea } =
      buildWorkspaceDom()
    const { unmount } = renderExplorerKeys(shell)

    // Ignores chatbox, terminal, and editor focus outside the explorer.
    for (const outsideTarget of [chatPrompt, terminalTextarea, editorTextarea]) {
      outsideTarget.focus()
      const outsideEvent = dispatchKey(outsideTarget, {
        key: '.',
        code: 'Period',
        metaKey: true,
        shiftKey: true
      })
      expect(outsideEvent.defaultPrevented).toBe(false)
      expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()
    }

    // Works when a row inside the explorer is focused.
    rowButton.focus()
    const fromRow = dispatchKey(rowButton, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(fromRow.defaultPrevented).toBe(true)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBe(false)

    // Swallows held repeats without toggling again.
    const repeated = dispatchKey(rowButton, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true,
      repeat: true
    })
    expect(repeated.defaultPrevented).toBe(true)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBe(false)

    // Works when the explorer viewport background itself is focused.
    viewport.focus()
    const fromViewport = dispatchKey(viewport, {
      key: '>',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(fromViewport.defaultPrevented).toBe(true)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()
    unmount()
  })

  it('uses Ctrl+Shift+. on Linux/Windows and respects custom rebindings when explorer is focused', () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64)')
    const { shell, rowButton } = buildWorkspaceDom()
    const { unmount } = renderExplorerKeys(shell)
    rowButton.focus()

    dispatchKey(rowButton, { key: '>', code: 'Period', ctrlKey: true, shiftKey: true })
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBe(false)

    act(() => {
      useAppStore.setState({ keybindings: { 'fileExplorer.toggleDotfiles': ['Mod+H'] } })
    })
    dispatchKey(rowButton, { key: '>', code: 'Period', ctrlKey: true, shiftKey: true })
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBe(false)

    dispatchKey(rowButton, { key: 'h', code: 'KeyH', ctrlKey: true })
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()
    unmount()
  })

  it('ignores filter input, inline input, and hidden explorer states', () => {
    const { shell, rowButton, filterInput } = buildWorkspaceDom()
    const { rerender, unmount } = renderExplorerKeys(shell)

    filterInput.focus()
    const inputEvent = dispatchKey(filterInput, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(inputEvent.defaultPrevented).toBe(false)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()

    rowButton.focus()
    rerender({
      inlineInput: { type: 'file', parentPath: '/repo', depth: 0 }
    })
    const inlineEvent = dispatchKey(rowButton, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(inlineEvent.defaultPrevented).toBe(false)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()

    rerender({ inlineInput: null })
    rowButton.focus()
    act(() => {
      useAppStore.setState({ rightSidebarExplorerView: 'search' })
    })
    const searchViewEvent = dispatchKey(rowButton, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(searchViewEvent.defaultPrevented).toBe(false)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()

    act(() => {
      useAppStore.setState({ rightSidebarExplorerView: 'files', rightSidebarOpen: false })
    })
    const closedSidebarEvent = dispatchKey(rowButton, {
      key: '.',
      code: 'Period',
      metaKey: true,
      shiftKey: true
    })
    expect(closedSidebarEvent.defaultPrevented).toBe(false)
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()
    unmount()
  })

  it('moves focus to the explorer viewport if hiding dotfiles unmounts a focused explorer row', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })

    const { shell, viewport, rowButton } = buildWorkspaceDom()
    const { unmount } = renderExplorerKeys(shell)
    rowButton.focus()

    dispatchKey(rowButton, { key: '.', code: 'Period', metaKey: true, shiftKey: true })
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBe(false)

    rowButton.remove()
    document.body.focus()
    for (const cb of rafCallbacks) {
      cb(0)
    }

    expect(document.activeElement).toBe(viewport)
    dispatchKey(viewport, { key: '.', code: 'Period', metaKey: true, shiftKey: true })
    expect(useAppStore.getState().showDotfilesByWorktree['wt-1']).toBeUndefined()
    unmount()
  })
})

describe('useFileExplorerKeys delete target', () => {
  beforeEach(() => {
    useAppStore.setState(initialStoreState, true)
    useAppStore.setState({
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files',
      keybindings: {}
    })
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64)')
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    setUserAgent(originalUserAgent)
  })

  const row = (name: string): TreeNode => ({
    name,
    path: `/repo/${name}`,
    relativePath: name,
    isDirectory: false,
    depth: 0
  })

  function pressDelete(selected: string[], focused: string) {
    const rows: TreeNode[] = [row('a'), row('x'), { ...row('o'), outsideProject: true }]
    const shell = document.createElement('div')
    const buttons = new Map<string, HTMLButtonElement>()
    rows.forEach((node, index) => {
      const wrapper = document.createElement('div')
      wrapper.dataset.index = String(index)
      const button = document.createElement('button')
      wrapper.appendChild(button)
      shell.appendChild(wrapper)
      buttons.set(node.name, button)
    })
    document.body.appendChild(shell)
    const requestDeleteAll = vi.fn()
    renderExplorerKeys(shell, {
      rowProjection: createFileExplorerRowProjection(rows),
      selectedPaths: new Set(selected.map((name) => `/repo/${name}`)),
      requestDeleteAll
    })

    const target = buttons.get(focused)
    if (!target) {
      throw new Error(`missing row ${focused}`)
    }
    target.focus()
    dispatchKey(target, { key: 'Delete', code: 'Delete' })
    return requestDeleteAll
  }

  it.each([
    { name: 'selected row, focus on another row', selected: ['a'], focused: 'x', want: ['a'] },
    {
      name: 'selected row while an outside row is focused',
      selected: ['a'],
      focused: 'o',
      want: ['a']
    },
    { name: 'mixed selection skips outside rows', selected: ['a', 'o'], focused: 'o', want: ['a'] }
  ])('$name', ({ selected, focused, want }) => {
    const requestDeleteAll = pressDelete(selected, focused)
    expect(requestDeleteAll).toHaveBeenCalledTimes(1)
    expect(requestDeleteAll.mock.calls[0][0].map((node: TreeNode) => node.name)).toEqual(want)
  })

  it('does not fall back to the focused row when only outside rows are selected', () => {
    expect(pressDelete(['o'], 'x')).not.toHaveBeenCalled()
  })
})

describe('useFileExplorerKeys arrow-key preview navigation', () => {
  beforeEach(() => {
    useAppStore.setState(initialStoreState, true)
    useAppStore.setState({
      rightSidebarOpen: true,
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'files',
      activeWorktreeId: 'wt-1',
      keybindings: {}
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  const buildRowsDom = (rows: TreeNode[]) => {
    const shell = document.createElement('div')
    shell.setAttribute('data-orca-explorer-shell', '')
    const buttons: HTMLButtonElement[] = []
    rows.forEach((_node, index) => {
      const wrapper = document.createElement('div')
      wrapper.dataset.index = String(index)
      const button = document.createElement('button')
      wrapper.appendChild(button)
      shell.appendChild(wrapper)
      buttons.push(button)
    })
    document.body.appendChild(shell)
    return { shell, buttons }
  }

  it('previews regular files on single-press arrow navigation and skips dirs, symlinks, and shift-range selection', () => {
    const rows: TreeNode[] = [
      { name: 'a.ts', path: '/repo/a.ts', relativePath: 'a.ts', isDirectory: false, depth: 0 },
      { name: 'b.ts', path: '/repo/b.ts', relativePath: 'b.ts', isDirectory: false, depth: 0 },
      { name: 'dir', path: '/repo/dir', relativePath: 'dir', isDirectory: true, depth: 0 },
      {
        name: 'link.ts',
        path: '/repo/link.ts',
        relativePath: 'link.ts',
        isDirectory: false,
        isSymlink: true,
        depth: 0
      }
    ]
    const { shell, buttons } = buildRowsDom(rows)
    const previewNode = vi.fn()
    const moveSelection = vi.fn()
    const { unmount } = renderExplorerKeys(shell, {
      rowProjection: createFileExplorerRowProjection(rows),
      selectedNode: rows[0],
      previewNode,
      moveSelection
    })

    buttons[0].focus()
    dispatchKey(buttons[0], { key: 'ArrowDown' })
    expect(moveSelection).toHaveBeenCalledWith('/repo/b.ts', 'replace')
    expect(previewNode).toHaveBeenCalledTimes(1)
    expect(previewNode).toHaveBeenLastCalledWith(rows[1])

    // Shift+Arrow extends selection without switching preview.
    buttons[0].focus()
    dispatchKey(buttons[0], { key: 'ArrowDown', shiftKey: true })
    expect(moveSelection).toHaveBeenLastCalledWith('/repo/b.ts', 'range')
    expect(previewNode).toHaveBeenCalledTimes(1)

    // Landing on a directory or symlink does not trigger passive preview.
    buttons[1].focus()
    dispatchKey(buttons[1], { key: 'ArrowDown' })
    expect(previewNode).toHaveBeenCalledTimes(1)

    buttons[2].focus()
    dispatchKey(buttons[2], { key: 'ArrowDown' })
    expect(previewNode).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('debounces held arrow repeats so only the landing file previews', () => {
    vi.useFakeTimers()
    const rows: TreeNode[] = [
      { name: 'a.ts', path: '/repo/a.ts', relativePath: 'a.ts', isDirectory: false, depth: 0 },
      { name: 'b.ts', path: '/repo/b.ts', relativePath: 'b.ts', isDirectory: false, depth: 0 },
      { name: 'c.ts', path: '/repo/c.ts', relativePath: 'c.ts', isDirectory: false, depth: 0 }
    ]
    const { shell, buttons } = buildRowsDom(rows)
    const previewNode = vi.fn()
    const { unmount } = renderExplorerKeys(shell, {
      rowProjection: createFileExplorerRowProjection(rows),
      selectedNode: rows[0],
      previewNode
    })

    buttons[0].focus()
    dispatchKey(buttons[0], { key: 'ArrowDown', repeat: true })
    buttons[1].focus()
    dispatchKey(buttons[1], { key: 'ArrowDown', repeat: true })
    expect(previewNode).not.toHaveBeenCalled()

    vi.advanceTimersByTime(80)
    expect(previewNode).toHaveBeenCalledTimes(1)
    expect(previewNode).toHaveBeenLastCalledWith(rows[2])
    unmount()
  })

  it('cancels a pending repeated preview on pointer selection or workspace switch', () => {
    vi.useFakeTimers()
    const rows: TreeNode[] = [
      { name: 'a.ts', path: '/repo/a.ts', relativePath: 'a.ts', isDirectory: false, depth: 0 },
      { name: 'b.ts', path: '/repo/b.ts', relativePath: 'b.ts', isDirectory: false, depth: 0 },
      { name: 'c.ts', path: '/repo/c.ts', relativePath: 'c.ts', isDirectory: false, depth: 0 }
    ]
    const { shell, buttons } = buildRowsDom(rows)
    const previewW1 = vi.fn()
    const previewW2 = vi.fn()
    const { rerender, unmount } = renderExplorerKeys(shell, {
      rowProjection: createFileExplorerRowProjection(rows),
      selectedNode: rows[0],
      activeWorktreeId: 'wt-1',
      previewNode: previewW1
    })

    // Pointer click inside the explorer within 80ms cancels the pending repeated arrow preview.
    buttons[0].focus()
    dispatchKey(buttons[0], { key: 'ArrowDown', repeat: true })
    buttons[2].dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(80)
    expect(previewW1).not.toHaveBeenCalled()

    // Switching workspaces within 80ms cancels W1's pending preview before W2 installs its handler.
    buttons[0].focus()
    dispatchKey(buttons[0], { key: 'ArrowDown', repeat: true })
    rerender({
      rowProjection: createFileExplorerRowProjection(rows),
      selectedNode: rows[0],
      activeWorktreeId: 'wt-2',
      previewNode: previewW2
    })
    vi.advanceTimersByTime(80)
    expect(previewW1).not.toHaveBeenCalled()
    expect(previewW2).not.toHaveBeenCalled()
    unmount()
  })

  it('does not let expired pending editor focus requests override the Explorer focus guard', () => {
    const shell = document.createElement('div')
    shell.setAttribute('data-orca-explorer-shell', '')
    const rowButton = document.createElement('button')
    shell.appendChild(rowButton)
    document.body.appendChild(shell)
    rowButton.focus()

    useAppStore.setState({
      pendingEditorFocusRequest: {
        fileId: '/repo/a.ts',
        worktreeId: 'wt-1',
        viewStateId: 'pane-1',
        focusedAtOpen: null,
        expiresAt: Date.now() - 1000,
        token: 42
      }
    })
    const autoFocusOwnerRef = { current: true }
    const shouldFocus = resolveMountedEditorAutoFocus({
      fileId: '/repo/a.ts',
      worktreeId: 'wt-1',
      viewStateId: 'pane-1',
      suppressedBySiblingReveal: false,
      autoFocusOwnerRef
    })
    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
    expect(shouldFocus()).toBe(false)

    // Without a pending focus request, mounting while focus stays in Explorer must not steal focus.
    const shouldFocusWithoutRequest = resolveMountedEditorAutoFocus({
      fileId: '/repo/a.ts',
      worktreeId: 'wt-1',
      viewStateId: 'pane-1',
      suppressedBySiblingReveal: false,
      autoFocusOwnerRef
    })
    expect(shouldFocusWithoutRequest()).toBe(false)
  })

  it('clears an earlier unconsumed pending editor focus request when opening a preview with focusEditor: false', () => {
    useAppStore.setState({
      pendingEditorFocusRequest: {
        fileId: '/repo/a.ts',
        worktreeId: 'wt-1',
        viewStateId: 'pane-1',
        focusedAtOpen: null,
        expiresAt: Date.now() + 30_000,
        token: 77
      }
    })
    useAppStore.getState().openFile(
      {
        filePath: '/repo/b.ts',
        relativePath: 'b.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        mode: 'edit'
      },
      { preview: true, focusEditor: false }
    )
    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
  })

  it('guards preview navigation on active open editor file and preview-tabs setting', () => {
    const baseState = {
      settings: getDefaultSettings('/fixture-home'),
      activeWorktreeId: 'wt-1',
      activeTabType: 'editor' as const,
      activeTabTypeByWorktree: { 'wt-1': 'editor' as const },
      activeFileId: '/repo/a.ts',
      activeFileIdByWorktree: { 'wt-1': '/repo/a.ts' },
      openFiles: [
        {
          id: '/repo/a.ts',
          filePath: '/repo/a.ts',
          relativePath: 'a.ts',
          worktreeId: 'wt-1',
          language: 'typescript',
          isDirty: false,
          mode: 'edit' as const
        }
      ]
    }
    expect(shouldPreviewFileExplorerNavigation(baseState, 'wt-1', '/repo/b.ts')).toBe(true)
    expect(shouldPreviewFileExplorerNavigation(baseState, 'wt-1', '/repo/a.ts')).toBe(false)
    expect(
      shouldPreviewFileExplorerNavigation(
        {
          ...baseState,
          activeTabType: 'terminal',
          activeTabTypeByWorktree: { 'wt-1': 'terminal' }
        },
        'wt-1',
        '/repo/b.ts'
      )
    ).toBe(false)
    expect(
      shouldPreviewFileExplorerNavigation(
        {
          ...baseState,
          settings: { ...baseState.settings, editorPreviewTabsEnabled: false }
        },
        'wt-1',
        '/repo/b.ts'
      )
    ).toBe(false)
  })
})
