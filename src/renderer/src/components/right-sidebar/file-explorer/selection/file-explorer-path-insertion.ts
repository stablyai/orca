import { nativeChatComposerTabInsertionTarget } from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import { writeWorkspaceFilePathsToTerminalPane } from '@/components/terminal-pane/input/file-drop/terminal-drop-handler'
import { terminalPaneInputTarget } from '@/components/terminal-pane/input/terminal-pane-input-target-registry'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store/index'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import { resolveFileExplorerOperationDragSource } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'

type FileExplorerInsertPathKind = 'absolute' | 'relative'

function fileExplorerInsertionPaths(
  nodes: readonly TreeNode[],
  pathKind: FileExplorerInsertPathKind
): string[] {
  return nodes.map((node) => (pathKind === 'absolute' ? node.path : node.relativePath))
}

function formatFileExplorerPathReferences(
  nodes: readonly TreeNode[],
  pathKind: FileExplorerInsertPathKind
): string {
  return `${fileExplorerInsertionPaths(nodes, pathKind).map(formatNativeChatFileReference).join(' ')} `
}

function insertFileExplorerPathsInChat(
  nodes: readonly TreeNode[],
  pathKind: FileExplorerInsertPathKind,
  workspaceId: string,
  tabId: string
): boolean {
  const target = nativeChatComposerTabInsertionTarget(tabId, workspaceId)
  if (!target || !target.handle.focus({ glow: true })) {
    return false
  }
  return (
    target.handle.insertFileReferences?.(fileExplorerInsertionPaths(nodes, pathKind)) ??
    target.handle.insertTypedText(formatFileExplorerPathReferences(nodes, pathKind))
  )
}

async function insertFileExplorerPathsInTerminal(
  nodes: readonly TreeNode[],
  pathKind: FileExplorerInsertPathKind,
  workspaceId: string,
  terminalTabId: string
): Promise<boolean> {
  const target = terminalPaneInputTarget(terminalTabId)
  const manager = target?.worktreeId === workspaceId ? target.managerRef.current : null
  const pane = manager?.getActivePane()
  if (!manager || !pane || !target) {
    return false
  }
  const sourceOwner = resolveFileExplorerOperationDragSource(
    nodes.map((node) => node.operationOwner)
  )
  if (!sourceOwner) {
    return false
  }

  const result = await writeWorkspaceFilePathsToTerminalPane({
    manager,
    paneTransports: target.paneTransportsRef.current,
    worktreeId: workspaceId,
    tabId: terminalTabId,
    cwd: target.cwd,
    paths: fileExplorerInsertionPaths(nodes, pathKind),
    source: { ...sourceOwner, workspaceId },
    paneLeafId: pane.leafId
  })
  return result.status === 'pasted' || (result.status === 'cancelled' && result.pathCount > 0)
}

/** Editor-like panes cannot accept explorer paths; a missing target still falls back to copy. */
export function canOfferFileExplorerPathInsertion(
  state: Pick<
    ReturnType<typeof useAppStore.getState>,
    'activeGroupIdByWorktree' | 'groupsByWorktree' | 'unifiedTabsByWorktree'
  >,
  workspaceId: string
): boolean {
  const tab = selectActiveTabForWorktree(state, workspaceId)
  return (
    !tab ||
    tab.contentType === 'terminal' ||
    tab.contentType === 'agent-session' ||
    tab.contentType === 'room'
  )
}

/** Insert explorer paths into the active terminal or chat surface without using the clipboard. */
export async function insertFileExplorerPathsInActivePane(
  nodes: readonly TreeNode[],
  pathKind: FileExplorerInsertPathKind,
  workspaceId: string
): Promise<boolean> {
  const tab = selectActiveTabForWorktree(useAppStore.getState(), workspaceId)
  if (!tab) {
    return false
  }
  if (tab.contentType === 'terminal') {
    return terminalPaneInputTarget(tab.entityId)?.activePaneIsChatLeaf
      ? insertFileExplorerPathsInChat(nodes, pathKind, workspaceId, tab.entityId)
      : insertFileExplorerPathsInTerminal(nodes, pathKind, workspaceId, tab.entityId)
  }
  if (tab.contentType === 'agent-session' || tab.contentType === 'room') {
    return insertFileExplorerPathsInChat(nodes, pathKind, workspaceId, tab.id)
  }
  return false
}
