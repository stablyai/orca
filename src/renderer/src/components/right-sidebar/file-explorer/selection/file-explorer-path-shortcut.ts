import type { TreeNode } from '../tree/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { formatFileExplorerPathsForClipboard } from './file-explorer-selection'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'

/** Copy and insertion chords share selection fallback; insertion never touches the clipboard. */
export function tryHandleFileExplorerPathShortcut({
  event,
  platform,
  keybindings,
  rowProjection,
  selectedNode,
  selectedPaths,
  pathOwner,
  insertPaths,
  findFocusedIndex
}: {
  event: KeyboardEvent
  platform: NodeJS.Platform
  keybindings: KeybindingOverrides
  rowProjection: FileExplorerRowProjection
  selectedNode: TreeNode | null
  selectedPaths: Set<string>
  pathOwner: LocalPathOpenOwner
  insertPaths: (nodes: readonly TreeNode[], pathKind: 'absolute' | 'relative') => void
  findFocusedIndex: () => number | null
}): boolean {
  const wantsCopyRelativePath = keybindingMatchesAction(
    'fileExplorer.copyRelativePath',
    event,
    platform,
    keybindings
  )
  const wantsCopyPath = keybindingMatchesAction(
    'fileExplorer.copyPath',
    event,
    platform,
    keybindings
  )
  const wantsInsertRelativePath = keybindingMatchesAction(
    'fileExplorer.insertRelativePathIntoPane',
    event,
    platform,
    keybindings
  )
  const wantsInsertPath = keybindingMatchesAction(
    'fileExplorer.insertPathIntoPane',
    event,
    platform,
    keybindings
  )
  if (!wantsCopyRelativePath && !wantsCopyPath && !wantsInsertRelativePath && !wantsInsertPath) {
    return false
  }

  const focused = findFocusedIndex()
  const node = (focused !== null ? rowProjection.getRowAtIndex(focused) : null) ?? selectedNode
  const selectedNodes = rowProjection.getRowsByPaths(selectedPaths)
  const fallbackNodes = selectedNodes.length > 0 ? selectedNodes : node ? [node] : []
  if (fallbackNodes.length === 0) {
    return true
  }
  if (wantsInsertRelativePath) {
    event.preventDefault()
    if (!event.repeat) {
      insertPaths(fallbackNodes, 'relative')
    }
    return true
  }
  if (wantsInsertPath) {
    event.preventDefault()
    if (!event.repeat) {
      insertPaths(fallbackNodes, 'absolute')
    }
    return true
  }
  if (wantsCopyRelativePath) {
    event.preventDefault()
    window.api.ui.writeClipboardText(
      formatFileExplorerPathsForClipboard(fallbackNodes, 'relative', pathOwner)
    )
    return true
  }
  if (wantsCopyPath) {
    event.preventDefault()
    window.api.ui.writeClipboardText(
      formatFileExplorerPathsForClipboard(fallbackNodes, 'absolute', pathOwner)
    )
    return true
  }
  return false
}
