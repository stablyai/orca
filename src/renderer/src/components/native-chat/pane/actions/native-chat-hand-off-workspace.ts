import { getAgentDetectionTargetKeyForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { findNativeChatMovedCheckout } from '../routing/native-chat-moved-checkout'

/** Where a chat's hand-off starts: the workspace its agent works in, which for a chat moved to
 *  another workspace is not the one that shows its tab. */
export function nativeChatHandOffWorkspace(
  { worktreeId, worktreePath }: NativeChatFileLinkContext,
  tabId: string,
  groupId: string | null | undefined
): Pick<
  AgentSessionContinuationRequest,
  'worktreeId' | 'workspacePath' | 'initialCwd' | 'groupId'
> {
  const state = useAppStore.getState()
  const hostId = getKnownExecutionHostIdForWorktree(state, worktreeId)
  const moved = findNativeChatMovedCheckout(state, tabId, worktreeId, hostId)
  // A nested workspace can hold a chat that never moved. The launch finds no host by id
  // for a hidden workspace or one that two hosts have.
  return moved &&
    !isPathInsideOrEqual(worktreePath, moved.path) &&
    getAgentDetectionTargetKeyForWorktree(state, moved.id)
    ? { worktreeId: moved.id, workspacePath: moved.path, initialCwd: moved.path }
    : { worktreeId, workspacePath: worktreePath, initialCwd: worktreePath, groupId }
}

/** Opens the workspace the hand-off started in, where a hand-off beside the chat is in view already. */
export function showNativeChatHandOff(startedIn: string | undefined, shownIn: string | undefined) {
  if (startedIn && startedIn !== shownIn) {
    activateAndRevealWorkspace(startedIn, {
      sidebarRevealBehavior: 'auto',
      navigationIntent: 'user-open'
    })
  }
}
