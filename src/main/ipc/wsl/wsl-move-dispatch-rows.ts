import { isStructuredWorkerHandle } from '../../../shared/orchestration/workers/structured-worker-handle'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { WslMoveDispatchRow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-gate-facts'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { sessionIdFromStructuredWorkerIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'

/** The open worker rows, read after the move's chat check has loaded the chat host. */
export async function readWslMoveDispatchRows(
  db: Pick<OrchestrationDb, 'terminalRecovery'> | null
): Promise<WslMoveDispatchRow[]> {
  const rows = db?.terminalRecovery.listLegacyWorkerTerminalRecoveryRows() ?? []
  return Promise.all(
    rows.map(async (row) => ({
      dispatchId: row.dispatch_id,
      worktreeId: row.worktree_id,
      state: row.worker_state,
      chatAgent: isStructuredWorkerHandle(row.agent_terminal_handle)
        ? await chatAgent(row.process_incarnation)
        : null
    }))
  )
}

/** Only a chat this run can read, with no agent here and no continue to come, counts as stopped. */
async function chatAgent(processIncarnation: string | null): Promise<'running' | 'stopped'> {
  const host = getStructuredAgentSessionHost()
  const sessionId = sessionIdFromStructuredWorkerIncarnation(processIncarnation)
  const session =
    host && sessionId
      ? resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
      : null
  if (!host || session?.kind !== 'here' || host.reads.agentRunning(session.sessionId)) {
    return 'running'
  }
  // At its usage limit a chat starts its agent again by itself once the limit resets.
  const limitWait = await host.usageLimitContinue
    .readCleanupUsageLimitWait(session.sessionId)
    .catch(() => 'unavailable')
  return limitWait === 'none' && !host.reads.agentRunning(session.sessionId) ? 'stopped' : 'running'
}
