import { isThreadLinkedChat } from '../../bots/bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from '../../bots/bot-finished-chat-eligibility'
import { sideChatOwesNoRunsOrAutomations } from '../../bots/bot-side-chat-handover'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { activeSessionWorkspaceId } from '../../runtime/terminal/wait/active-worktree-context-fallback'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import { pluginChatUnavailable, pluginOwnedChat, type PluginOwnedChat } from './plugin-owned-chat'

function isPinned(runtime: OrcaRuntimeService, { sessionId, record }: PluginOwnedChat): boolean {
  const list = runtime.resolveLocalStructuredSessionSnapshotWorktreeId(record.location.workspaceId)
  return (
    runtime.mobileSessionTabsByWorktree
      .get(list)
      ?.tabs.some(
        (tab) => tab.type === 'agent-session' && tab.sessionId === sessionId && tab.isPinned
      ) === true
  )
}

/** Facts that keep it open, read again right before its agent stops. */
function isNeeded(runtime: OrcaRuntimeService, chat: PluginOwnedChat): boolean {
  const { host, sessionId, rootId } = chat
  const ids = [...new Set([rootId, sessionId])]
  const db = runtime.getExistingOrchestrationDb()
  const status = host.readStatusSummary(sessionId)
  return (
    resolveStructuredWorkerIdentityForSession(sessionId, db) !== null ||
    isThreadLinkedChat(runtime, ids) ||
    // Only an agent's own chats have automations bound to them, and those are never a plugin's.
    !sideChatOwesNoRunsOrAutomations(db, [], '', ids, new Set(ids)) ||
    status?.status === 'attention' ||
    Boolean(status?.awaitsAnswer || status?.usageLimitContinue) ||
    // A `/loop` wakeup due soon ends with its agent.
    host.deps.adapter.awaitsSchedule?.(sessionId, Date.now()) === true ||
    isPinned(runtime, chat)
  )
}

/** Work an unloaded chat's close cannot see for itself. */
async function hasSavedWork({ host, sessionId }: PluginOwnedChat): Promise<boolean> {
  return (
    (await hasQueuedRecoverableSubmission(host, sessionId)) ||
    (await host.deps.recoveryCapsule?.holds(sessionId)) === true
  )
}

/** Stops an idle chat's agent and closes its tab, or throws and leaves both as they were. */
export async function closeChatForPlugin(
  runtime: OrcaRuntimeService,
  chatId: string,
  scope: PluginHostCallScope
): Promise<void> {
  await runtime.ensureStructuredAgentSessionHost()
  const focusNow = () => activeSessionWorkspaceId(runtime.requireStore().getWorkspaceSession?.())
  const focusedAtStart = focusNow()
  const focused = await runtime.resolveActiveWorktreeContext()
  const chat = pluginOwnedChat(runtime, chatId)
  if (!chat || focused?.worktreeId !== chat.record.location.workspaceId) {
    throw pluginChatUnavailable()
  }
  const { sessionId, store } = chat
  const isClosed = (): boolean => sessionTabPlaceCheck(store)(sessionId) === 'closed'
  if (isClosed()) {
    return
  }
  const kept = new PluginHostCallError('conflict', 'this chat is in use; close it in Orca instead')
  if (isNeeded(runtime, chat) || (await hasSavedWork(chat))) {
    throw kept
  }
  let refused: unknown
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    evictedBy: 'plugin-chat-close',
    closesHeldTab: true,
    admitClose: (work) => {
      try {
        scope.signal?.throwIfAborted()
        scope.assertActive()
        if (focusNow() !== focusedAtStart) {
          throw pluginChatUnavailable()
        }
      } catch (error) {
        refused = error
        return false
      }
      const live = work.state === 'idle' ? pluginOwnedChat(runtime, chatId) : null
      return live?.sessionId === sessionId && !isNeeded(runtime, live)
    }
  })
  if (refused !== undefined) {
    throw refused
  }
  if (!outcome.stopped || !isClosed()) {
    throw kept
  }
}
