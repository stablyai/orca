import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { acquiredAgentSessionAccount } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatAssigneeSessionId } from './chat-assignee'
import { structuredWorkerSessionIdOf } from './session-worker-liveness'

export function workerAcquiredAccount(
  worker: {
    agentTerminalHandle: string | null
    resource?: { process_incarnation: string | null } | null
  },
  db: OrchestrationDb
) {
  const sessionId =
    chatAssigneeSessionId(worker.agentTerminalHandle) ??
    structuredWorkerSessionIdOf(
      {
        agentTerminalHandle: worker.agentTerminalHandle,
        resource: worker.resource && { processIncarnation: worker.resource.process_incarnation }
      },
      db
    )
  const host = getStructuredAgentSessionHost()
  if (!sessionId || !host) {
    return undefined
  }
  const session = resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
  if (session.kind !== 'here') {
    return undefined
  }
  const record = host.deps.store.getRecord(session.sessionId)
  if (!record) {
    return undefined
  }
  return validatedWorkerAccount(record, host.deps.store.hostId)
}

export function validatedWorkerAccount(record: AgentSessionRecord, hostId: string) {
  const acquired = acquiredAgentSessionAccount(record, hostId)
  if (!acquired || acquired.recipe.route !== 'managed') {
    return undefined
  }
  return { provider: record.provider, accountId: acquired.recipe.accountId }
}

export function workerAcquiredAccountForDispatch(
  db: OrchestrationDb,
  dispatchId: string,
  handle: string | null
) {
  const row = db.listWorkerTerminalResources({ dispatchIds: [dispatchId], limit: 1 })[0]
  return workerAcquiredAccount(row ?? { agentTerminalHandle: handle }, db)
}
