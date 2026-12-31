// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { useDeletedRowFocus } from './use-deleted-row-focus'
import { useFileExplorerKeys } from './useFileExplorerKeys'
import * as keybindingMatching from '#shared/keybindings/matching'

const initialStoreState = useAppStore.getState()
const originalUserAgent = navigator.userAgent

function setUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', {
    value,
    configurable: true
  })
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

  it('leaves a toolbar menu ArrowDown to the trigger without routing row copy shortcuts', () => {
    const shell = document.createElement('div')
    shell.innerHTML = '<div data-explorer-toolbar><button aria-haspopup="menu">More</button></div>'
    document.body.appendChild(shell)
    const trigger = shell.querySelector('button')
    if (!trigger) {
      throw new Error('missing toolbar menu trigger')
    }
    const selected = row('a')
    const delivered = vi.fn()
    trigger.addEventListener('keydown', delivered)
    renderExplorerKeys(shell, {
      rowProjection: createFileExplorerRowProjection([selected]),
      selectedPaths: new Set([selected.path]),
      selectedNode: selected
    })
    const matchShortcut = vi.spyOn(keybindingMatching, 'keybindingMatchesAction')
    try {
      trigger.focus()
      const event = dispatchKey(trigger, { key: 'ArrowDown', code: 'ArrowDown' })
      expect(delivered).toHaveBeenCalledOnce()
      expect(event.defaultPrevented).toBe(false)
      const checkedActions = matchShortcut.mock.calls.map(([action]) => action)
      expect(checkedActions).not.toContain('fileExplorer.copyPath')
      expect(checkedActions).not.toContain('fileExplorer.copyRelativePath')
    } finally {
      matchShortcut.mockRestore()
    }
  })

  function pressDelete(selected: string[], focused: string, repeat = false) {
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
    dispatchKey(target, { key: 'Delete', code: 'Delete', repeat })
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

  it('does not delete the next row while the key is held', () => {
    expect(pressDelete([], 'x', true)).not.toHaveBeenCalled()
  })

  // The next Delete would otherwise edit the file that is shown in its place.
  it.each([
    { name: 'the list keeps the keyboard', userClicked: false },
    { name: 'a click elsewhere gets it', userClicked: true }
  ])('when the next tab takes focus during a delete, $name', async ({ userClicked }) => {
    document.body.innerHTML =
      '<div id="list"><div data-index="0"><button>a</button></div></div><textarea></textarea>'
    const list = document.querySelector<HTMLDivElement>('#list')
    const editor = document.querySelector('textarea')
    list?.querySelector('button')?.focus()
    const { result, rerender } = renderHook(
      ({ rows }) =>
        useDeletedRowFocus({
          containerRef: { current: list },
          rowProjection: createFileExplorerRowProjection(rows),
          activeWorktreeId: 'wt-1',
          scrollToIndex: () => {},
          requestDeleteAll: async () => {}
        }),
      { initialProps: { rows: [row('a'), row('b')] } }
    )
    result.current([row('a')])
    if (userClicked) {
      editor?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    }
    editor?.focus()
    if (list) {
      list.innerHTML = '<div data-index="0"><button>b</button></div>'
    }
    rerender({ rows: [row('b')] })
    await new Promise((resolve) => setTimeout(resolve))
    expect(document.activeElement).toBe(userClicked ? editor : list?.querySelector('button'))
  })
})
