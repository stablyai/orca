import { nativeChatComposerTabInsertionTarget } from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import { writeWorkspaceFilePathsToTerminalPane } from '@/components/terminal-pane/input/file-drop/terminal-drop-handler'
import { terminalPaneInputTarget } from '@/components/terminal-pane/input/terminal-pane-input-target-registry'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store/index'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import { resolveFileExplorerOperationDragSource } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'

type FileExplorerInsertPathKind = 'absolute' | 'relative'

export type FileExplorerPathInsertionResult =
  | { status: 'inserted' }
  | { status: 'partial'; insertedCount: number }
  | { status: 'unavailable' }

function fileExplorerInsertionCompletion(
  insertedCount: number,
  totalCount: number
): FileExplorerPathInsertionResult {
  if (insertedCount >= totalCount) {
    return { status: 'inserted' }
  }
  return insertedCount > 0 ? { status: 'partial', insertedCount } : { status: 'unavailable' }
}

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
  tabId: string,
  leafId?: string
): boolean {
  const target = nativeChatComposerTabInsertionTarget(tabId, workspaceId, leafId)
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
): Promise<FileExplorerPathInsertionResult> {
  const target = terminalPaneInputTarget(terminalTabId)
  const manager = target?.worktreeId === workspaceId ? target.managerRef.current : null
  const pane = manager?.getActivePane()
  if (!manager || !pane || !target) {
    return { status: 'unavailable' }
  }
  const sourceOwner = resolveFileExplorerOperationDragSource(
    nodes.map((node) => node.operationOwner)
  )
  if (!sourceOwner) {
    return { status: 'unavailable' }
  }

  const paths = fileExplorerInsertionPaths(nodes, pathKind)
  const result = await writeWorkspaceFilePathsToTerminalPane({
    manager,
    paneTransports: target.paneTransportsRef.current,
    worktreeId: workspaceId,
    tabId: terminalTabId,
    cwd: target.cwd,
    paths,
    source: { ...sourceOwner, workspaceId },
    pathFormat: 'text',
    paneLeafId: pane.leafId
  })
  return fileExplorerInsertionCompletion('pathCount' in result ? result.pathCount : 0, paths.length)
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
): Promise<FileExplorerPathInsertionResult> {
  const tab = selectActiveTabForWorktree(useAppStore.getState(), workspaceId)
  if (!tab) {
    return { status: 'unavailable' }
  }
  if (tab.contentType === 'terminal') {
    const inputTarget = terminalPaneInputTarget(tab.entityId)
    if (inputTarget?.activePaneIsChatLeaf) {
      const leafId = inputTarget.managerRef.current?.getActivePane()?.leafId
      if (!leafId) {
        return { status: 'unavailable' }
      }
      return insertFileExplorerPathsInChat(nodes, pathKind, workspaceId, tab.entityId, leafId)
        ? { status: 'inserted' }
        : { status: 'unavailable' }
    }
    return insertFileExplorerPathsInTerminal(nodes, pathKind, workspaceId, tab.entityId)
  }
  if (tab.contentType === 'agent-session' || tab.contentType === 'room') {
    return insertFileExplorerPathsInChat(nodes, pathKind, workspaceId, tab.id)
      ? { status: 'inserted' }
      : { status: 'unavailable' }
  }
  return { status: 'unavailable' }
}
