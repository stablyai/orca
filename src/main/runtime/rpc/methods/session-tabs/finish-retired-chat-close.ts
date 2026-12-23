import { inheritedChatRun } from '../../../../native-chat/agent-session-wire/termination/structured-agent-session-closed-chat-stop'
import { agentSessionRowId } from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { hostSnapshotAffirmsAgentSessions } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeMobileSessionTabsResult
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runsForBot } from '../../../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredSessionCloseSettled } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { refusedMobileSessionTabClose } from '../../../session-lifecycle/close/mobile-session-tab-close-outcome'
import type { RpcContext } from '../../core'
import { requireStructuredSessionHost } from '../structured-sessions/creation/structured-agent-session-gate'

export async function finishRetiredChatClose(
  context: RpcContext,
  snapshot: RuntimeMobileSessionTabsResult,
  tabId: string,
  sessionId: string
): Promise<RuntimeMobileSessionTabCloseResult> {
  const host = requireStructuredSessionHost(context, sessionId)
  const { runtime } = context
  const retired = () =>
    getStructuredAgentSessionHost() === host &&
    host.deps.store.getConversation(sessionId)?.location.workspaceId === snapshot.worktree &&
    host.deps.store.isSessionExplicitlyClosed(sessionId) &&
    runtime.currentLocalStructuredSessionPresentation(sessionId) === null &&
    runtime.chatTabPeople(sessionId).every((person) => person === 'owner') &&
    !runsForBot(runtime.bots, sessionId)
  if (
    agentSessionRowId(sessionId, tabId) !== tabId ||
    !hostSnapshotAffirmsAgentSessions(snapshot) ||
    snapshot.tabs.some(
      (tab) => tab.id === tabId || (tab.type === 'agent-session' && tab.sessionId === sessionId)
    ) ||
    !retired()
  ) {
    return refusedMobileSessionTabClose('retirement-owner')
  }
  const stopped = () =>
    !host.reads.agentStarting(sessionId) &&
    !host.reads.startWindingDown(sessionId) &&
    structuredSessionCloseSettled(sessionId)
  if (!stopped() || inheritedChatRun(host.deps, sessionId)) {
    // Recheck in the session's serialized close, after any concurrent reopen.
    await host.close(sessionId, 'user-close', {
      admit: (work) => work.sessionId === sessionId && retired()
    })
  }
  return retired() && stopped()
    ? { closed: true, retirementConfirmed: true, agentStopped: true }
    : refusedMobileSessionTabClose('unknown-liveness')
}
