import type { AgentSessionOwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

export function probeStructuredAgentSessionOwner(
  deps: StructuredAgentSessionHostDeps,
  sessionId: string
): Promise<AgentSessionOwnerProbe> {
  const record = deps.store.getRecord(sessionId)
  if (!record || (record.lease.ownerProcess === null && record.lease.claimStatus !== 'reserved')) {
    return Promise.resolve({ outcome: 'reservation-unused' })
  }
  return probeStructuredAgentSessionRecord(deps, record)
}

export function probeStructuredAgentSessionRecord(
  deps: StructuredAgentSessionHostDeps,
  record: AgentSessionRecord
): Promise<AgentSessionOwnerProbe> {
  return (
    deps.probeOwner?.(record) ??
    Promise.resolve({
      outcome: 'indeterminate',
      reason: 'This host cannot probe structured session owners.'
    })
  )
}
