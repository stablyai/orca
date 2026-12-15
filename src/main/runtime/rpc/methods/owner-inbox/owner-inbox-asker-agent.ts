// The agent and model behind an asker, as it names them when it asks. Display only: ownership and delivery never read it.
import type { OwnerInboxAsker } from '../../../orchestration/db/owner-inbox/owner-inbox-entry-rows'
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { RpcContext } from '../../core'

type AskerAgent = Pick<OwnerInboxAsker, 'agent' | 'model'>
type StatusRow = ReturnType<RpcContext['runtime']['getAgentStatusRowsForPane']>[number]

const freshness = (row: StatusRow): number => row.evidenceObservedAt ?? row.receivedAt

const NONE: AskerAgent = { agent: null, model: null }

/** A chat session's provider and the model its record carries. */
export function chatAskerAgentOf(orcaSessionId: string): AskerAgent {
  const record = readAgentSessionRecordStore()?.getRecord(orcaSessionId)
  return record ? { agent: record.provider, model: record.options?.model ?? null } : NONE
}

/** A terminal agent's type and model from the pane's freshest status row. */
export function paneAskerAgentOf(runtime: RpcContext['runtime'], paneKey: string): AskerAgent {
  let freshest: StatusRow | null = null
  for (const row of runtime.getAgentStatusRowsForPane(paneKey)) {
    if (!freshest || freshness(row) > freshness(freshest)) {
      freshest = row
    }
  }
  return freshest ? { agent: freshest.agentType ?? null, model: freshest.model ?? null } : NONE
}
