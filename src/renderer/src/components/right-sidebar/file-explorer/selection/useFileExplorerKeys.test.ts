// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { dispatchAppMenuPasteEvent } from '@/lib/clipboard/menu/app-menu-paste'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '../tree/file-explorer-types'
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
  return renderHook(
    (props: Partial<Parameters<typeof useFileExplorerKeys>[0]>) =>
      useFileExplorerKeys({
        containerRef: { current: container },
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
        onPasteShortcut: () => {},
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

describe('useFileExplorerKeys paste shortcut', () => {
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

  it('pastes through the shortcut when the explorer is focused', () => {
    const { shell, rowButton } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    rowButton.focus()
    const event = dispatchKey(rowButton, { key: 'v', code: 'KeyV', metaKey: true })
    expect(event.defaultPrevented).toBe(true)
    expect(onPasteShortcut).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('ignores paste while the name filter input is focused', () => {
    const { shell, filterInput } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    filterInput.focus()
    const event = dispatchKey(filterInput, { key: 'v', code: 'KeyV', metaKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })

  it('ignores paste while an inline rename input is active', () => {
    const { shell, rowButton } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { rerender, unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    rerender({ inlineInput: { type: 'file', parentPath: '/repo', depth: 0 } })
    rowButton.focus()
    const event = dispatchKey(rowButton, { key: 'v', code: 'KeyV', metaKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })

  it('ignores paste when the sidebar is closed or the explorer view is inactive', () => {
    const { shell, rowButton } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    rowButton.focus()
    act(() => {
      useAppStore.setState({ rightSidebarOpen: false })
    })
    const closedEvent = dispatchKey(rowButton, { key: 'v', code: 'KeyV', metaKey: true })
    expect(closedEvent.defaultPrevented).toBe(false)
    expect(onPasteShortcut).not.toHaveBeenCalled()

    act(() => {
      useAppStore.setState({ rightSidebarOpen: true, rightSidebarExplorerView: 'search' })
    })
    const searchEvent = dispatchKey(rowButton, { key: 'v', code: 'KeyV', metaKey: true })
    expect(searchEvent.defaultPrevented).toBe(false)
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })

  it('ignores paste when focus is outside the explorer', () => {
    const { shell, chatPrompt, terminalTextarea, editorTextarea } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    for (const outsideTarget of [chatPrompt, terminalTextarea, editorTextarea]) {
      outsideTarget.focus()
      const event = dispatchKey(outsideTarget, { key: 'v', code: 'KeyV', metaKey: true })
      expect(event.defaultPrevented).toBe(false)
    }
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })
})

describe('useFileExplorerKeys app-menu paste event', () => {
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
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('claims the app-menu paste event when the explorer is focused', () => {
    const { shell, rowButton } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    rowButton.focus()
    const claimed = dispatchAppMenuPasteEvent()
    expect(claimed).toBe(true)
    expect(onPasteShortcut).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('yields the app-menu paste event to an editable focus inside or outside the explorer', () => {
    const { shell, filterInput, chatPrompt, editorTextarea } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    for (const editableTarget of [filterInput, chatPrompt, editorTextarea]) {
      editableTarget.focus()
      const claimed = dispatchAppMenuPasteEvent()
      expect(claimed).toBe(false)
    }
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })

  it('does not subscribe to the app-menu paste event on the web client', () => {
    vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    const { shell, rowButton } = buildWorkspaceDom()
    const onPasteShortcut = vi.fn()
    const { unmount } = renderExplorerKeys(shell, { onPasteShortcut })

    rowButton.focus()
    const claimed = dispatchAppMenuPasteEvent()
    expect(claimed).toBe(false)
    expect(onPasteShortcut).not.toHaveBeenCalled()
    unmount()
  })
})
