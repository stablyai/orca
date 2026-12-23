import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AiVaultSessionDragPayload } from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { useAppStore } from '@/store'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { shareIdOfSharedHostId } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { targetFor, linkedChatOwner, openLinkedChat, unavailable } from './open-linked-chat'

export function openDroppedChat(
  worktreeId: string,
  groupId: string,
  payload: AiVaultSessionDragPayload
) {
  if (
    payload.structuredSession &&
    dropLinkedChat(worktreeId, groupId, payload.structuredSession, payload.sessionExecutionHostId)
  ) {
    return
  }
  void activateAiVaultStructuredSession({
    ...payload,
    executionHostId: payload.sessionExecutionHostId
  })
}
function dropLinkedChat(
  worktreeId: string,
  groupId: string,
  session: { workspaceId: string; sessionId: string },
  owner?: ExecutionHostId
) {
  const target = targetFor(worktreeId, groupId)
  if (
    !target ||
    !owner ||
    !isOwnWorkspaceKey(session.workspaceId) ||
    !isOwnWorkspaceKey(worktreeId) ||
    session.workspaceId === worktreeId
  ) {
    return false
  }
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[session.workspaceId]?.find(
      (t) => t.entityId === session.sessionId && linkedChatOwner(t) === owner
    )
  if (!tab) {
    const runtime = structuredAgentSessionTargetForHost(owner)
    if (!runtime || shareIdOfSharedHostId(owner)) {
      return false
    }
    const current = () => Boolean(targetFor(worktreeId, groupId))
    void import('@/lib/agent-session/open/open-existing-structured-session')
      .then(async ({ openExistingStructuredSession, defaultDeps }) => {
        if (!current()) {
          return
        }
        const result = await openExistingStructuredSession(session, {
          target: runtime,
          current,
          present: () => {},
          deps: {
            ...defaultDeps,
            activate: ({ worktreeId: source, sessionId }) => {
              if (!current() || source !== session.workspaceId || sessionId !== session.sessionId) {
                return false
              }
              const restored = useAppStore
                .getState()
                .unifiedTabsByWorktree[source]?.find(
                  (t) => t.entityId === sessionId && linkedChatOwner(t) === owner
                )
              if (!restored) {
                return false
              }
              openLinkedChat(target, restored, owner)
              return true
            }
          }
        })
        if (result !== 'activated' && current()) {
          unavailable()
        }
      })
      .catch(unavailable)
    return true
  }
  openLinkedChat(target, tab, owner)
  return true
}
