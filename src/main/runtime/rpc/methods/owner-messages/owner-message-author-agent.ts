// The agent and model behind a message's writer, as they were when it wrote. Display only.
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import type { RpcContext } from '../../core'

type AuthorAgent = Pick<OwnerMessage, 'agent' | 'model'>
type StatusRow = ReturnType<
  RpcContext['runtime']['parts']['agents']['getAgentStatusRowsForPane']
>[number]

const freshness = (row: StatusRow): number => row.evidenceObservedAt ?? row.receivedAt

const NONE: AuthorAgent = { agent: null, model: null }

/** A chat session's provider and the model its record carries. */
function chatAuthorAgentOf(orcaSessionId: string): AuthorAgent {
  const record = readAgentSessionRecordStore()?.getRecord(orcaSessionId)
  return record ? { agent: record.provider, model: record.options?.model ?? null } : NONE
}

/** A terminal agent's type and model from the pane's freshest status row. */
function paneAuthorAgentOf(runtime: RpcContext['runtime'], paneKey: string): AuthorAgent {
  let freshest: StatusRow | null = null
  for (const row of runtime.parts.agents.getAgentStatusRowsForPane(paneKey)) {
    if (!freshest || freshness(row) > freshness(freshest)) {
      freshest = row
    }
  }
  return freshest ? { agent: freshest.agentType ?? null, model: freshest.model ?? null } : NONE
}

/** A chat by its session, a terminal agent by its pane. */
export function authorAgentOf(
  runtime: RpcContext['runtime'],
  { orcaSessionId, paneKey }: OwnerMessageAuthor
): AuthorAgent {
  if (orcaSessionId) {
    return chatAuthorAgentOf(orcaSessionId)
  }
  return paneKey ? paneAuthorAgentOf(runtime, paneKey) : NONE
}
