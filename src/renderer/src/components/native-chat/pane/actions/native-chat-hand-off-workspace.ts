import { getAgentDetectionTargetKeyForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { opensInThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { findNativeChatMovedCheckout } from '../routing/native-chat-moved-checkout'
import { resolveNativeChatSessionFolder } from '../routing/native-chat-tab-directory'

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
  const movedHostId = getResolvedExecutionHostIdForWorktree(state, moved?.id)
  const sessionFolder = resolveNativeChatSessionFolder(state, tabId, worktreeId)
  // A workspace around the folder may only surround a deleted checkout, and a nested one can hold
  // a chat that never moved. The launch finds its host by id, so that must be the chat's host, and
  // nothing can start in a workspace that another window draws.
  return moved &&
    sessionFolder &&
    normalizeRuntimePathForComparison(sessionFolder) ===
      normalizeRuntimePathForComparison(moved.path) &&
    !isPathInsideOrEqual(worktreePath, moved.path) &&
    movedHostId &&
    isExecutionHostForWorktree(state, moved.id, movedHostId, hostId) &&
    opensInThisWindow(moved.id, moved.hostId) &&
    getAgentDetectionTargetKeyForWorktree(state, moved.id)
    ? { worktreeId: moved.id, workspacePath: moved.path, initialCwd: moved.path }
    : { worktreeId, workspacePath: worktreePath, initialCwd: worktreePath, groupId }
}

/** Opens the workspace the hand-off started in, where a hand-off beside the chat is in view already. */
export function showNativeChatHandOff(startedIn: string | undefined, shownIn: string | undefined) {
  if (startedIn && startedIn !== shownIn) {
    activateAndRevealWorkspace(startedIn, {
      sidebarRevealBehavior: 'auto',
      navigationIntent: 'user-open',
      providesInitialSurface: true
    })
  }
}
