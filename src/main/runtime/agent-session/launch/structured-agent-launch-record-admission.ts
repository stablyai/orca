// A launch's record: it exists, belongs to the agent, runs on this host, and pins what the agent drives.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import type { StructuredAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'
import {
  agentDrivesSession,
  migrationAdjustedHandleChain
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

export function admittedRecord(
  definition: StructuredAgentDefinition,
  store: Pick<AgentSessionRecordStore, 'selectWritableRecord' | 'requireWritableRecord'>,
  sessionId: string
): AgentSessionRecord {
  if (store.selectWritableRecord(sessionId).kind === 'missing') {
    throw new Error(`no durable agent-session record for ${sessionId}`)
  }
  const record = store.requireWritableRecord(sessionId)
  if (record.provider !== definition.agent) {
    throw new Error(`session ${sessionId} is a ${record.provider} session`)
  }
  const { location } = record
  // A session pinned elsewhere belongs to that host; local launch would create a second provider-session writer.
  if (!isNativeLocalLocation(location)) {
    throw new Error(
      `${definition.agent} structured sessions run on the local host, not ${location.executionHostId}`
    )
  }
  const agents = { definition: (agent: string) => (agent === definition.agent ? definition : null) }
  if (!agentDrivesSession(agents, record)) {
    // A transport migration (OMP's ACP-to-RPC cutover) leaves same-agent handles nothing can resume;
    // dropping those relics opens the session fresh instead of hard-erroring every migrated chat.
    const migrated = {
      ...record,
      providerHandleChain: migrationAdjustedHandleChain(definition, record.providerHandleChain)
    }
    if (
      migrated.providerHandleChain.length !== record.providerHandleChain.length &&
      agentDrivesSession(agents, migrated)
    ) {
      return migrated
    }
    const pin = definition.accountHomeVariable ?? definition.accountLocatorKind
    throw new Error(
      `session ${sessionId}'s account home or handles are not ${definition.agent}'s: its sessions pin ${pin} and hold ${definition.handleTransport} handles`
    )
  }
  return record
}
