import type { TreeNode } from '../tree/file-explorer-types'
import { useAppStore } from '@/store/index'
import { openAddToChatMenuAt } from '@/components/native-chat/selection-quotes/add-to-chat-point-menu'
import { formatFileExplorerChatReferences } from './file-explorer-selection'

/** Opens the Add to chat target list at `anchor` for the nodes' paths; nothing is sent or read. */
export function openFileExplorerAddToChat(
  nodes: readonly TreeNode[],
  anchor: { x: number; y: number }
): void {
  const worktreeId = useAppStore.getState().activeWorktreeId
  const quote = formatFileExplorerChatReferences(nodes)
  if (worktreeId && quote) {
    openAddToChatMenuAt({ worktreeId, quote, launchSource: 'native_chat', ...anchor })
  }
}
