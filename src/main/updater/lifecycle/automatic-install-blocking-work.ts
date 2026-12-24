import { hasInProcessTerminalSessions } from '../../ipc/pty/provider/kill-all'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hasPlainSshTerminalSessions } from '../../ssh/plain-ssh-terminal/plain-ssh-terminal-sessions'
import { hasPendingOrchestrationRequests } from '../../runtime/orchestration/pending-orchestration-requests'

/** Whether an automatic restart would interrupt work owned by this process. */
export function hasAutomaticInstallBlockingWork(): boolean {
  return (
    hasPendingOrchestrationRequests() ||
    hasInProcessTerminalSessions() ||
    hasPlainSshTerminalSessions() ||
    (getStructuredAgentSessionHost()?.reads.agentsStoppedByQuit().length ?? 0) > 0
  )
}
