import { isDeepStrictEqual } from 'node:util'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionRunPlacement,
  withRelayedRunTreeExited,
  type AgentSessionRunPlacement
} from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import {
  agentSessionLeaseMayBeHeld,
  agentSessionLeasePossiblyWriting
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'

export function releasedRelayExitCandidate(
  record: AgentSessionRecord
): Extract<AgentSessionRunPlacement, { kind: 'relayed' }> | null {
  const { lease } = record
  const placement = agentSessionRunPlacement(record)
  if (
    placement?.kind !== 'relayed' ||
    placement.workload ||
    placement.outcomeLost === true ||
    placement.fence < 1 ||
    lease.minimumNextFence !== undefined ||
    agentSessionLeaseMayBeHeld(lease) ||
    !agentSessionLeasePossiblyWriting(lease)
  ) {
    return null
  }
  const gap = lease.runtimeFence - placement.fence
  // The relay was the last owner, released without proof.
  if (gap === 1) {
    return placement
  }
  // One reservation was refused before it reattached or spawned, so no process started after this
  // relay; its durable pre-spawn provenance keeps the gap to this fence fully explained.
  if (gap === 3 && placement.preSpawnRefusedFence === placement.fence + 2) {
    return placement
  }
  return null
}

export function recordReleasedRelayExit(
  record: AgentSessionRecord,
  {
    fence,
    placement,
    observedAt
  }: {
    fence: number
    placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
    observedAt: number
  }
): AgentSessionRecord {
  const { lease } = record
  if (
    lease.runtimeFence !== fence ||
    !isDeepStrictEqual(releasedRelayExitCandidate(record), placement)
  ) {
    return record
  }
  return withRelayedRunTreeExited(
    {
      ...record,
      lease: {
        ...lease,
        deathEvidence: {
          kind: 'exit-observed',
          detail: 'recorded relay run proven gone',
          observedAt,
          ownerFence: placement.fence
        }
      }
    },
    placement.fence
  )
}
