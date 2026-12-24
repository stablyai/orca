import { createPlacementQueue, placementKey } from './linked-chat-placement'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AiVaultSessionDragPayload } from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { useAppStore } from '@/store'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { shareIdOfSharedHostId } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { targetFor, linkedChatOwner, openLinkedChat, unavailable } from './open-linked-chat'

const queueRestore = createPlacementQueue()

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
    (session.workspaceId === worktreeId && owner === target.hostId)
  ) {
    return false
  }
  const runtime = structuredAgentSessionTargetForHost(owner)
  if (!runtime || shareIdOfSharedHostId(owner)) {
    return false
  }
  const findSource = () =>
    useAppStore
      .getState()
      .unifiedTabsByWorktree[session.workspaceId]?.find(
        (tab) => tab.entityId === session.sessionId && linkedChatOwner(tab) === owner
      )
  const key = placementKey({
    destination: worktreeId,
    destinationHost: target.hostId,
    owner,
    source: session.workspaceId,
    session: session.sessionId
  })
  queueRestore(key, target, (finish) => {
    const tab = findSource()
    if (tab) {
      openLinkedChat(finish(), tab, owner)
      return
    }
    // The restore service shares the first caller's callbacks across destinations.
    // Validate the session there, then place each destination after settlement.
    void import('@/lib/agent-session/open/open-existing-structured-session')
      .then(({ openExistingStructuredSession, defaultDeps }) =>
        openExistingStructuredSession(session, {
          target: runtime,
          current: () => true,
          present: () => {},
          deps: {
            ...defaultDeps,
            activate: ({ worktreeId: source, sessionId }) =>
              source === session.workspaceId && sessionId === session.sessionId && !!findSource()
          }
        })
      )
      .then(
        (result) => {
          const latest = finish()
          const restored = result === 'activated' ? findSource() : undefined
          if (!restored) {
            return unavailable()
          }
          openLinkedChat(latest, restored, owner)
        },
        () => {
          finish()
          unavailable()
        }
      )
  })
  return true
}
