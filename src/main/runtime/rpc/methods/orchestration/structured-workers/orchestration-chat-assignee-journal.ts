import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { StructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

/** What a worker transcript read needs of the session it reads, and what its cursor is bound to. */
export type StructuredJournalSource = Pick<
  StructuredWorkerIdentity,
  'sessionId' | 'processIncarnation' | 'paneKey'
>

/** Read the chat's entire /clear lineage from its root and bind the cursor there; null for non-chat assignees. */
export function chatAssigneeJournal(
  db: OrchestrationDb,
  dispatchId: string
): { source: StructuredJournalSource; agent: AgentType } | null {
  const handle =
    db.workerDispatches.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    db.dispatches.getDispatchContextById(dispatchId)?.assignee_handle
  const chat = chatAssigneeSessionId(handle)
  if (!handle || !chat) {
    return null
  }
  const root = readAgentSessionRecordStore()?.getRecord(chat)
  if (!root) {
    throw new OrchestrationError(
      'transcript_required',
      `The transcript for Dispatch ${dispatchId} could not be read; this host has no record of its chat.`
    )
  }
  // The chat's address stands in for a worker's pane and incarnation: it is its whole identity.
  return {
    source: { sessionId: chat, processIncarnation: handle, paneKey: handle },
    agent: root.provider
  }
}
