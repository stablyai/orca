// @vitest-environment happy-dom
import React, { useMemo } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '../tree/file-explorer-types'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import type { FileExplorerCopyKind } from '../selection/file-explorer-selection'
import { CombinedSearchRowView } from '../combined-search/CombinedSearchRowView'
import type { NameMatchRowActions } from '../combined-search/use-name-match-row-actions'
import { FileExplorerRow } from './FileExplorerRow'

const initialStoreState = useAppStore.getState()
const originalUserAgent = navigator.userAgent

const NODES: TreeNode[] = [
  {
    name: 'alpha.ts',
    path: '/repo/alpha.ts',
    relativePath: 'alpha.ts',
    isDirectory: false,
    depth: 0
  },
  { name: 'beta.ts', path: '/repo/beta.ts', relativePath: 'beta.ts', isDirectory: false, depth: 0 },
  {
    name: 'gamma.ts',
    path: '/repo/gamma.ts',
    relativePath: 'gamma.ts',
    isDirectory: false,
    depth: 0
  }
]

const noop = (): void => {}

function setUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

function ExplorerRowsHarness({
  isMac,
  onOpenNode,
  onPinNode,
  onCopyPaths
}: {
  isMac: boolean
  onOpenNode: (node: TreeNode) => void
  onPinNode?: (node: TreeNode) => void
  onCopyPaths?: (node: TreeNode, kind: FileExplorerCopyKind, selected: string[]) => void
}): React.JSX.Element {
  const rowProjection = useMemo(() => createFileExplorerRowProjection(NODES), [])
  const selection = useFileExplorerSelection(rowProjection, isMac, 'local')

  return (
    <div>
      <output aria-label="Selected paths">{[...selection.selectedPaths].join(',')}</output>
      {NODES.map((node) => (
        <FileExplorerRow
          key={node.path}
          node={node}
          isExpanded={false}
          isLoading={false}
          isSelected={selection.selectedPaths.has(node.path)}
          isFlashing={false}
          selectedPaths={selection.selectedPaths}
          nodeStatus={null}
          statusColor={null}
          isIgnored={false}
          deleteShortcutLabel=""
          canOpenInOrcaBrowser={false}
          canCollapseFolderSubtree={false}
          targetDir="/repo"
          targetDepth={0}
          selectionSize={selection.selectedPaths.has(node.path) ? selection.selectedPaths.size : 1}
          onClick={(event) => selection.selectRowWithModifiers(node, event, onOpenNode)}
          onDoubleClick={() => onPinNode?.(node)}
          onViewFile={() => onOpenNode(node)}
          onContextMenuSelect={() => selection.preserveSelectionForContextMenu(node)}
          onCopyPaths={(kind) => onCopyPaths?.(node, kind, [...selection.selectedPaths])}
          onStartNew={noop}
          onStartRename={noop}
          onDuplicate={noop}
          onAddFolderAsProject={noop}
          canAddAsProject={false}
          onOpenInTerminal={noop}
          onRequestDelete={noop}
          onCollapseFolderSubtree={noop}
          onFindInFolder={noop}
          onMoveDrop={noop}
          onDragTargetChange={noop}
          onDragSourceChange={noop}
          onDragExpandDir={noop}
          onNativeDragTargetChange={noop}
          onNativeDragExpandDir={noop}
        />
      ))}
    </div>
  )
}

function makeSearchRowActions(): NameMatchRowActions {
  return {
    open: noop,
    copyPaths: noop,
    startNew: noop,
    startRename: noop,
    duplicate: noop,
    requestDelete: noop,
    dragStart: noop,
    canOpenInOrcaBrowser: () => false,
    deleteShortcutLabel: '',
    connectionId: null,
    runtimeDownloadContext: null
  }
}

afterEach(() => {
  cleanup()
  setUserAgent(originalUserAgent)
  useAppStore.setState(initialStoreState, true)
})

describe('FileExplorerRow right-click and macOS Ctrl+click', () => {
  it('opens the context menu on macOS Ctrl+click without opening the file or breaking multi-select', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const onOpenNode = vi.fn()
    const onCopyPaths = vi.fn()

    render(<ExplorerRowsHarness isMac onOpenNode={onOpenNode} onCopyPaths={onCopyPaths} />)
    const alphaRow = screen.getByRole('button', { name: 'alpha.ts' })
    const betaRow = screen.getByRole('button', { name: 'beta.ts' })

    // macOS Ctrl+click emits pointerdown/mousedown/contextmenu followed by pointerup/mouseup/click with ctrlKey=true.
    fireEvent.pointerDown(betaRow, { button: 0, ctrlKey: true, pointerId: 1, pointerType: 'mouse' })
    fireEvent.mouseDown(betaRow, { button: 0, ctrlKey: true })
    fireEvent.contextMenu(betaRow, { button: 0, ctrlKey: true, clientX: 16, clientY: 16 })
    fireEvent.pointerUp(betaRow, { button: 0, ctrlKey: true, pointerId: 1, pointerType: 'mouse' })
    fireEvent.mouseUp(betaRow, { button: 0, ctrlKey: true })
    fireEvent.click(betaRow, { button: 0, ctrlKey: true })

    expect(onOpenNode).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Selected paths').textContent).toBe('/repo/beta.ts')

    const copyPathItem = await screen.findByRole('menuitem', { name: /Copy Path/i })
    fireEvent.click(copyPathItem)
    expect(onCopyPaths).toHaveBeenCalledWith(NODES[1], 'absolute', ['/repo/beta.ts'])
    expect(onOpenNode).not.toHaveBeenCalled()

    // Cmd+click builds a multi-selection; Ctrl+click inside it preserves the group and still does not open.
    fireEvent.click(alphaRow, { button: 0, metaKey: true })
    expect(screen.getByLabelText('Selected paths').textContent).toBe('/repo/beta.ts,/repo/alpha.ts')
    fireEvent.contextMenu(alphaRow, { button: 0, ctrlKey: true, clientX: 16, clientY: 16 })
    fireEvent.click(alphaRow, { button: 0, ctrlKey: true })
    expect(onOpenNode).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Selected paths').textContent).toBe('/repo/beta.ts,/repo/alpha.ts')
  })

  it('ignores the trailing click when Control is released before mouse-up on macOS', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const onOpenNode = vi.fn()

    render(<ExplorerRowsHarness isMac onOpenNode={onOpenNode} />)
    const betaRow = screen.getByRole('button', { name: 'beta.ts' })

    fireEvent.contextMenu(betaRow, { button: 0, ctrlKey: true, clientX: 16, clientY: 16 })
    await screen.findByRole('menuitem', { name: /Copy Path/i })
    fireEvent.click(betaRow, { button: 0, ctrlKey: false })

    expect(onOpenNode).not.toHaveBeenCalled()
  })

  it('does not open the file on right-click or premature release over a menu item', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const onOpenNode = vi.fn()

    render(<ExplorerRowsHarness isMac onOpenNode={onOpenNode} />)
    const betaRow = screen.getByRole('button', { name: 'beta.ts' })

    fireEvent.contextMenu(betaRow, { button: 2, clientX: 16, clientY: 16 })
    const viewFileItem = await screen.findByRole('menuitem', { name: /View File/i })

    fireEvent.pointerUp(viewFileItem, { button: 2, pointerId: 1, pointerType: 'mouse' })
    fireEvent.pointerUp(viewFileItem, {
      button: 0,
      ctrlKey: true,
      pointerId: 1,
      pointerType: 'mouse'
    })

    expect(onOpenNode).not.toHaveBeenCalled()
  })

  it('preserves left-click open, double-click pin, and Windows/Linux Ctrl+click multi-select', () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64)')
    const onOpenNode = vi.fn()
    const onPinNode = vi.fn()

    render(<ExplorerRowsHarness isMac={false} onOpenNode={onOpenNode} onPinNode={onPinNode} />)
    const alphaRow = screen.getByRole('button', { name: 'alpha.ts' })
    const betaRow = screen.getByRole('button', { name: 'beta.ts' })

    fireEvent.click(alphaRow, { button: 0 })
    expect(onOpenNode).toHaveBeenCalledTimes(1)
    expect(onOpenNode).toHaveBeenCalledWith(NODES[0])

    fireEvent.doubleClick(alphaRow, { button: 0 })
    expect(onPinNode).toHaveBeenCalledTimes(1)
    expect(onPinNode).toHaveBeenCalledWith(NODES[0])

    // On Linux/Windows, Ctrl+click toggles multi-selection instead of acting as a context-menu gesture.
    fireEvent.click(alphaRow, { button: 0, ctrlKey: true })
    fireEvent.click(betaRow, { button: 0, ctrlKey: true })
    expect(screen.getByLabelText('Selected paths').textContent).toBe('/repo/alpha.ts,/repo/beta.ts')
    expect(onOpenNode).toHaveBeenCalledTimes(1)
  })

  it('does not activate combined search file rows on macOS Ctrl+click or while menu is open', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const onActivate = vi.fn()
    const matchNode = NODES[0]

    render(
      <>
        <CombinedSearchRowView
          row={{
            type: 'name',
            match: {
              relativePath: matchNode.relativePath,
              name: matchNode.name,
              dir: '',
              ignored: false
            }
          }}
          index={0}
          active={false}
          onActivate={onActivate}
          query="alpha"
          rowActions={makeSearchRowActions()}
          toNode={() => matchNode}
          workspaceId="wt-1"
          onFocusLost={noop}
        />
        <CombinedSearchRowView
          row={{
            type: 'file',
            fileResult: {
              filePath: matchNode.path,
              relativePath: matchNode.relativePath,
              matches: [{ line: 1, column: 1, matchLength: 5, lineContent: 'alpha' }]
            },
            collapsed: false
          }}
          index={1}
          active={false}
          onActivate={onActivate}
          query="alpha"
          rowActions={makeSearchRowActions()}
          toNode={() => matchNode}
          workspaceId="wt-1"
          onFocusLost={noop}
        />
      </>
    )

    const [nameOption, fileOption] = screen.getAllByRole('option')
    fireEvent.contextMenu(nameOption, { button: 0, ctrlKey: true, clientX: 16, clientY: 16 })
    const nameMenu = await screen.findByRole('menu')
    fireEvent.click(nameOption, { button: 0, ctrlKey: true })
    fireEvent.click(nameOption, { button: 0, ctrlKey: false })
    fireEvent.doubleClick(nameOption, { button: 0, ctrlKey: false })
    expect(onActivate).not.toHaveBeenCalled()

    fireEvent.keyDown(nameMenu, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(nameOption, { button: 0 })
    expect(onActivate).toHaveBeenCalledWith(0, false)

    // CopyPathMenu on text-search file rows also suppresses early Control release while open.
    fireEvent.contextMenu(fileOption, { button: 0, ctrlKey: true, clientX: 16, clientY: 16 })
    const copyMenu = await screen.findByRole('menu')
    fireEvent.click(fileOption, { button: 0, ctrlKey: false })
    expect(onActivate).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(copyMenu, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(fileOption, { button: 0 })
    expect(onActivate).toHaveBeenCalledWith(1, false)
  })
})
