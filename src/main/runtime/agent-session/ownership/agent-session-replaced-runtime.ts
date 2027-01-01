// The profile lock proves replaced host runtimes lost their pipes, not that provider processes died.
// Attribute only runtimes this host replaced; terminal claims and unknown owners provide no such evidence.

import { providerRelayKeptFromLastRun } from '../../../provider-relay/app-provider-relays'
import {
  agentSessionRunPlacement,
  deathEvidenceEndsRun
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionOrcaStopCause } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import {
  listUncachedAgentSessionConversations,
  type AgentSessionStoreState
} from '../records/agent-session-store-state'

export type AgentSessionReplacedRuntime = {
  /** The replaced runtime that held the last owner, when the lease or its unsettled run names it. */
  runtime?: string
  /** The highest fence a replaced runtime granted; every lower fence was granted before it. */
  fence: number
  /** Its writer kept running under the terminal host and this app reattached it: nothing ended. */
  kept?: true
  /** The last renewal of the owner loaded at `fence`, its last proof of life. */
  lastProvenAliveAt?: number
  /** How the runtime holding the owner loaded at `fence` ended, when its record says. */
  runtimeEnd?: AgentSessionOrcaStopCause
}

/** A reattached kept writer is the replaced runtime's own agent, still running its turn. */
class KeptWriterAwareReplacedRuntimes extends Map<string, AgentSessionReplacedRuntime> {
  override get(sessionId: string): AgentSessionReplacedRuntime | undefined {
    const replaced = super.get(sessionId)
    return replaced && providerRelayKeptFromLastRun(sessionId)
      ? { ...replaced, kept: true }
      : replaced
  }
}

export function agentSessionReplacedRuntimes(
  state: AgentSessionStoreState,
  args: { hostId: string; incarnation: string }
): ReadonlyMap<string, AgentSessionReplacedRuntime> {
  const replaced = new KeptWriterAwareReplacedRuntimes()
  // Restart bookkeeping only needs the projections for this scan.
  for (const conversation of listUncachedAgentSessionConversations(state)) {
    const { sessionId, ownerObservation: lease, currentFence } = conversation
    const placement =
      lease.ownerProcess === null &&
      (lease.claimStatus === 'released' || lease.claimStatus === 'reserved')
        ? agentSessionRunPlacement(conversation)
        : null
    const owner =
      lease.ownerProcess ??
      (placement?.kind === 'relayed' &&
      !placement.rootExited &&
      !placement.outcomeLost &&
      !deathEvidenceEndsRun(lease.deathEvidence, placement.fence)
        ? placement.agent
        : null)
    // Exclude terminal claims, other hosts and this process's reinstalled runtime, which may still own a live transport.
    if (
      lease.claimStatus === 'conflicted' ||
      (owner && (owner.hostId !== args.hostId || owner.runtime === args.incarnation))
    ) {
      continue
    }
    const runtimeEnd = owner?.runtime ? state.runtimeEnds?.get(owner.runtime) : undefined
    replaced.set(sessionId, {
      fence: currentFence,
      ...(owner?.runtime ? { runtime: owner.runtime } : {}),
      ...(lease.ownerProcess ? { lastProvenAliveAt: lease.lastRenewedAt } : {}),
      ...(runtimeEnd ? { runtimeEnd } : {})
    })
  }
  return replaced
}
