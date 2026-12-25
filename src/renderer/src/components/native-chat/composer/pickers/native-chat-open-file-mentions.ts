import type { AppState } from '@/store/types'
import { resolveEditorFileHostAuthority } from '@/components/editor/model-lifetime/identity/editor-file-host-platform'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { workspaceTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { snapshotStructuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { authorityKey } from '../../../../../../shared/execution-host/host-authority'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'

/** Open disk files the chat's own host can name, including files outside its workspace. */
export function nativeChatOpenFileMentionPaths(
  state: AppState,
  tabId: string,
  worktreeId: string | null
): string[] {
  if (!worktreeId) {
    return []
  }
  const tab = workspaceTabById(state.unifiedTabsByWorktree[worktreeId], tabId)
  // A retained chat's owner does not change when another twin workspace becomes active.
  const owner = resolveOwner(
    {
      ...snapshotStructuredAgentSessionOwnerInputs(state),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    },
    { workspaceId: worktreeId, hostId: tab?.executionHostId }
  )
  if (owner.kind !== 'resolved') {
    return []
  }
  const root = resolveNativeChatTabDirectory(state, tabId, worktreeId, tab?.executionHostId)
  if (!root) {
    return []
  }
  const chatOwner = authorityKey(owner.owner)
  const seen = new Set<string>()
  const paths: string[] = []
  for (const file of state.openFiles) {
    if (
      (file.mode !== 'edit' && file.mode !== 'markdown-preview') ||
      file.isUntitled ||
      file.pendingOwnerMigration ||
      file.externalMutation === 'deleted' ||
      file.externalMutation === 'renamed' ||
      !isRuntimePathAbsolute(file.filePath)
    ) {
      continue
    }
    const fileOwner = resolveEditorFileHostAuthority(state, file)
    if (!fileOwner || authorityKey(fileOwner) !== chatOwner) {
      continue
    }
    const key = normalizeRuntimePathForComparison(file.filePath)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const relative = relativePathInsideRoot(root, file.filePath)
    paths.push(relative || file.filePath)
  }
  return paths
}
