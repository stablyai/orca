import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { chatWorkspaceByTabId } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { resolveNativeChatAttachmentHost } from '../../components/native-chat/attachments/uploads/native-chat-attachment-owner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

/**
 * The folder an attachment or image picker should open in for a chat: its worktree's directory, when that
 * lives on this machine. A remote worktree's path means nothing to a local OS dialog, so it reads as no
 * preference and the dialog falls back to its own default.
 */
export function attachmentPickerDefaultPath(
  state: AppState,
  worktreeId: string | null | undefined
): string | undefined {
  if (!worktreeId) {
    return undefined
  }
  const hostId = resolveNativeChatAttachmentHost(state, worktreeId)
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const path = findKnownWorktreeById(state, worktreeId, hostId)?.path
  return typeof path === 'string' && path.length > 0 ? path : undefined
}

/** A terminal-backed chat resolves its worktree through the tab that holds it. */
export function attachmentPickerDefaultPathForTab(
  state: AppState,
  terminalTabId: string | null | undefined
): string | undefined {
  if (!terminalTabId) {
    return undefined
  }
  return attachmentPickerDefaultPath(
    state,
    chatWorkspaceByTabId(state.tabsByWorktree, terminalTabId) ?? null
  )
}
