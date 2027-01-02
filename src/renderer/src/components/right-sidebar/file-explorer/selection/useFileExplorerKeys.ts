import { canWriteFileExplorerNode } from '@/lib/files/explorer/file-explorer-types'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { getExplorerTreeView } from '@/store/slices/right-sidebar/right-sidebar-route'
import { selectRightSidebarAwaitsWorkspace } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import type React from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { isDoubleTapBinding } from '#shared/keybindings/normalization'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { InlineInput } from '../mutations/file-explorer-inline-input-row'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { useMovedSelectionIndex } from './use-moved-selection-index'
import { formatFileExplorerPathsForClipboard } from './file-explorer-selection'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import {
  applyFileExplorerNavigation,
  createFileExplorerRowFocusController,
  type SelectionMode
} from './file-explorer-keyboard-navigation'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { tryHandleFileExplorerDotfilesShortcut } from './file-explorer-dotfiles-shortcut'
import { tryHandleEditorCopyPathShortcut } from './file-explorer-editor-copy-path'
import {
  tryHandleFileExplorerUndoShortcut,
  tryHandleUndoAfterFileOperation
} from './file-explorer-undo-shortcut'
import {
  tryHandleFileExplorerFindShortcut,
  tryHandleFileExplorerSearchShortcut,
  type OpenExplorerSearchOptions
} from './file-explorer-search-shortcut'

// The native toolbar menu owns bare ArrowDown, not any Explorer row shortcut.
function shouldYieldToolbarMenuArrowDown(event: KeyboardEvent): boolean {
  return (
    event.key === 'ArrowDown' &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    Boolean(document.activeElement?.closest('[data-explorer-toolbar] [aria-haspopup="menu"]'))
  )
}

export function shouldIgnoreFileExplorerKeyTarget(target: EventTarget | null): boolean {
  return (
    isEditableTarget(target) ||
    (target instanceof Element &&
      target.closest('[data-ignore-file-explorer-keys="true"]') !== null)
  )
}

const REVEAL_ACTION = 'fileExplorer.revealInFileManager'

function createRevealShortcut(keybindings: KeybindingOverrides) {
  const reader = keybindings[REVEAL_ACTION]?.some(isDoubleTapBinding)
    ? createKeyboardDoubleTapReader()
    : null
  if (reader) {
    addAppKeyListener('keyup', reader.readKeyUp)
    // A tap before focus left the row must not combine with one after it returns.
    window.addEventListener('blur', reader.reset, true)
  }
  return {
    matches(event: KeyboardEvent, platform: NodeJS.Platform) {
      const detected = reader?.readKeyDown(event)
      return keybindingMatchesAction(
        REVEAL_ACTION,
        detected ? { doubleTapModifier: detected.modifier } : event,
        platform,
        keybindings
      )
    },
    dispose() {
      if (reader) {
        removeAppKeyListener('keyup', reader.readKeyUp)
        window.removeEventListener('blur', reader.reset, true)
      }
    }
  }
}

function revealSelection(
  e: KeyboardEvent,
  target: TreeNode | null,
  owner: LocalPathOpenOwner
): void {
  if (
    !target ||
    e.defaultPrevented ||
    e.isComposing ||
    hasVisibleOverlay({ ignoreDismissed: true })
  ) {
    return
  }
  e.preventDefault()
  e.stopImmediatePropagation()
  if (!e.repeat) {
    void revealInFileManager(target.path, owner)
  }
}

/** Only Copy Path also works in the selected file's editor; the rest need explorer focus so typing stays untouched. */
export function useFileExplorerKeys(opts: {
  containerRef: React.RefObject<HTMLDivElement | null>
  rowProjection: FileExplorerRowProjection
  expandedPaths: Set<string>
  canToggleDirectories: boolean
  inlineInput: InlineInput | null
  selectedPaths: Set<string>
  selectedNode: TreeNode | null
  activateNode: (node: TreeNode) => void
  moveSelection: (targetPath: string, mode: SelectionMode) => void
  toggleDir: (worktreeId: string, dirPath: string) => void
  startRename: (node: TreeNode) => void
  requestDelete: (node: TreeNode) => void
  requestDeleteAll: (nodes: TreeNode[]) => void
  scrollToIndex: (index: number) => void
  onOpenSearch?: (options?: OpenExplorerSearchOptions) => void
  activeWorktreeId: string | null
  pathOwner: LocalPathOpenOwner
}): void {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const rightSidebarExplorerView = useAppStore(getExplorerTreeView)
  const keybindings = useAppStoreKey('keybindings')

  const rowProjectionRef = useRef(opts.rowProjection)
  rowProjectionRef.current = opts.rowProjection
  const expandedPathsRef = useRef(opts.expandedPaths)
  expandedPathsRef.current = opts.expandedPaths
  const canToggleDirectoriesRef = useRef(opts.canToggleDirectories)
  canToggleDirectoriesRef.current = opts.canToggleDirectories
  const inlineInputRef = useRef(opts.inlineInput)
  inlineInputRef.current = opts.inlineInput
  const selectedPathsRef = useRef(opts.selectedPaths)
  selectedPathsRef.current = opts.selectedPaths
  const selectedNodeRef = useRef(opts.selectedNode)
  selectedNodeRef.current = opts.selectedNode
  const findMovedSelectionIndex = useMovedSelectionIndex(opts)
  const pathOwnerRef = useRef(opts.pathOwner)
  const onOpenSearchRef = useRef(opts.onOpenSearch)
  useLayoutEffect(() => {
    pathOwnerRef.current = opts.pathOwner
    onOpenSearchRef.current = opts.onOpenSearch
  }, [opts.pathOwner, opts.onOpenSearch])
  const startRenameRef = useRef(opts.startRename)
  startRenameRef.current = opts.startRename
  const requestDeleteRef = useRef(opts.requestDelete)
  requestDeleteRef.current = opts.requestDelete
  const requestDeleteAllRef = useRef(opts.requestDeleteAll)
  requestDeleteAllRef.current = opts.requestDeleteAll
  const activateNodeRef = useRef(opts.activateNode)
  activateNodeRef.current = opts.activateNode
  const moveSelectionRef = useRef(opts.moveSelection)
  moveSelectionRef.current = opts.moveSelection
  const toggleDirRef = useRef(opts.toggleDir)
  toggleDirRef.current = opts.toggleDir
  const scrollToIndexRef = useRef(opts.scrollToIndex)
  scrollToIndexRef.current = opts.scrollToIndex
  const activeWorktreeIdRef = useRef(opts.activeWorktreeId)
  activeWorktreeIdRef.current = opts.activeWorktreeId

  useEffect(() => {
    // Use virtual-row data-index; inline rename has no TreeNode and falls back to the row above.
    const findFocusedIndex = (): number | null => {
      const el = document.activeElement as HTMLElement | null
      if (!el || !opts.containerRef.current?.contains(el)) {
        return null
      }
      const wrapper = el.closest<HTMLElement>('[data-index]')
      if (!wrapper) {
        return null
      }
      const raw = wrapper.dataset.index
      if (raw === undefined) {
        return null
      }
      const idx = Number(raw)
      if (rowProjectionRef.current.getRowAtIndex(idx) === null) {
        return idx > 0 ? idx - 1 : null
      }
      return idx
    }

    const focusInExplorer = (): boolean => {
      const el = document.activeElement
      if (!el || !opts.containerRef.current) {
        return false
      }
      if (opts.containerRef.current.contains(el)) {
        return true
      }
      // Fallback: Radix portaled nodes or timing quirks — shell is marked explicitly.
      return (
        el instanceof Element &&
        el.closest('[data-orca-explorer-shell]') === opts.containerRef.current
      )
    }

    const rowFocus = createFileExplorerRowFocusController(
      () => opts.containerRef.current,
      focusInExplorer
    )

    const isDirExpanded = (path: string): boolean => expandedPathsRef.current.has(path)

    const revealShortcut = createRevealShortcut(keybindings)
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!rightSidebarOpen || rightSidebarTab !== 'explorer' || inlineInputRef.current) {
        return
      }
      // The panel stays mounted behind the start page's placeholder.
      if (selectRightSidebarAwaitsWorkspace(useAppStore.getState(), 'explorer')) {
        return
      }
      if (shouldYieldToolbarMenuArrowDown(e)) {
        return
      }
      const platform = getShortcutPlatform()
      if (
        tryHandleFileExplorerFindShortcut({
          event: e,
          platform,
          keybindings,
          containerRef: opts.containerRef,
          onOpenSearch: onOpenSearchRef.current
        })
      ) {
        return
      }
      if (
        rightSidebarExplorerView !== 'files' ||
        tryHandleUndoAfterFileOperation({ event: e, platform, keybindings }) ||
        tryHandleEditorCopyPathShortcut({
          event: e,
          platform,
          keybindings,
          activeWorktreeId: activeWorktreeIdRef.current,
          selectedPaths: selectedPathsRef.current
        }) ||
        shouldIgnoreFileExplorerKeyTarget(e.target)
      ) {
        return
      }

      // Undo and dotfiles toggle own the whole shell, including Radix’s scrollbar sibling outside the viewport.
      if (!focusInExplorer()) {
        return
      }
      const wantsReveal = revealShortcut.matches(e, platform)
      if (
        tryHandleFileExplorerDotfilesShortcut({
          event: e,
          platform,
          keybindings,
          activeWorktreeId: activeWorktreeIdRef.current,
          containerRef: opts.containerRef
        })
      ) {
        return
      }
      if (tryHandleFileExplorerUndoShortcut({ event: e, platform, keybindings })) {
        return
      }

      const focusedButton = document.activeElement
      const segmentPath =
        focusedButton instanceof HTMLElement ? focusedButton.dataset.compactPath : undefined
      if (
        applyFileExplorerNavigation(
          {
            rowProjection: rowProjectionRef.current,
            activeWorktreeId: activeWorktreeIdRef.current,
            selectedNode: selectedNodeRef.current,
            findMovedSelectionIndex,
            isExpanded: isDirExpanded,
            canToggleDirectories: canToggleDirectoriesRef.current,
            findFocusedIndex,
            handlers: {
              moveSelection: moveSelectionRef.current,
              toggleDir: toggleDirRef.current,
              scrollToIndex: scrollToIndexRef.current,
              focusRowAtIndex: rowFocus.focusRowAtIndex
            }
          },
          e
        )
      ) {
        return
      }

      if (tryHandleFileExplorerSearchShortcut(e, onOpenSearchRef.current)) {
        return
      }

      const inToolbar =
        document.activeElement instanceof Element &&
        document.activeElement.closest('[data-explorer-toolbar]') !== null
      const focused = findFocusedIndex()
      const node =
        (segmentPath ? rowProjectionRef.current.getRowByPath(segmentPath) : null) ??
        (focused !== null ? rowProjectionRef.current.getRowAtIndex(focused) : null) ??
        selectedNodeRef.current
      if (!inToolbar && wantsReveal) {
        // Focus can stay on a deselected row. Hiding dotfiles can also hide the active
        // selection while leaving other selected rows visible.
        const selected = selectedPathsRef.current
        const target =
          node && selected.has(node.path)
            ? node
            : (selectedNodeRef.current ??
              rowProjectionRef.current.getRowsByPaths(selected)[0] ??
              node)
        revealSelection(e, target, pathOwnerRef.current)
        return
      }

      if (!inToolbar && e.key === ' ' && !e.shiftKey && node) {
        e.preventDefault()
        activateNodeRef.current(node)
        return
      }

      if (!inToolbar && e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        // Why: Ctrl-click can deselect the focused row; rename the active selection, not the row it left.
        const renameNode =
          node && !selectedPathsRef.current.has(node.path)
            ? (selectedNodeRef.current ?? node)
            : node
        // Rows listed through an outside folder link are browse-only; main refuses their writes.
        if (renameNode && canWriteFileExplorerNode(renameNode)) {
          e.preventDefault()
          startRenameRef.current(renameNode)
          return
        }
      }

      const wantsDelete = keybindingMatchesAction('fileExplorer.delete', e, platform, keybindings)
      const wantsCopyRelativePath = keybindingMatchesAction(
        'fileExplorer.copyRelativePath',
        e,
        platform,
        keybindings
      )
      const wantsCopyPath = keybindingMatchesAction(
        'fileExplorer.copyPath',
        e,
        platform,
        keybindings
      )
      if (!wantsDelete && !wantsCopyRelativePath && !wantsCopyPath) {
        return
      }

      // Act on the highlighted rows; the focused row can be one the user just deselected.
      const selectedNodes = rowProjectionRef.current.getRowsByPaths(selectedPathsRef.current)
      const targetNodes = selectedNodes.length > 0 ? selectedNodes : node ? [node] : []
      if (wantsDelete) {
        const deletableNodes = targetNodes.filter(canWriteFileExplorerNode)
        if (deletableNodes.length > 0) {
          e.preventDefault()
          // Focus goes on to the next row, so a held key would delete file after file.
          if (!e.repeat) {
            requestDeleteAllRef.current(deletableNodes)
          }
        }
        return
      }
      if (targetNodes.length === 0) {
        return
      }
      if (wantsCopyRelativePath) {
        e.preventDefault()
        void copyPathText(
          formatFileExplorerPathsForClipboard(targetNodes, 'relative', pathOwnerRef.current)
        )
        return
      }
      if (wantsCopyPath) {
        e.preventDefault()
        void copyPathText(
          formatFileExplorerPathsForClipboard(targetNodes, 'absolute', pathOwnerRef.current)
        )
      }
    }

    addAppKeyListener('keydown', onKeyDown)
    return () => {
      revealShortcut.dispose()
      rowFocus.cancel()
      removeAppKeyListener('keydown', onKeyDown)
    }
  }, [
    keybindings,
    rightSidebarExplorerView,
    rightSidebarOpen,
    rightSidebarTab,
    opts.containerRef,
    findMovedSelectionIndex
  ])
}
