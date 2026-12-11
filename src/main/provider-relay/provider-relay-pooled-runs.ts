import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRunDaemon } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  keptProviderRelay,
  type KeptProviderRelay
} from './app-provider-relays'
import {
  providerRelayRunGate,
  type ProviderRelayRunGateOptions
} from './provider-relay-run-liveness'
import { providerRelayRebinding } from './provider-relay-kept-rebind'
import { keptProviderRelayAttachable } from './provider-relay-launch-inventory'
import { connectedRelayClient } from './provider-relay-connected-client'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
import { providerRelayPlacedRun, providerRelayPlacedRunOf } from './provider-relay-placed-records'

/** A chat's last run on a shared server: which relay and daemon start, and its commands' tag. */
export type PooledRelayRun = { relayId: string; daemon: AgentSessionRunDaemon; workload: string }

/** Where a relayed shared server runs, for its chats' run placements. */
export type PooledRelayServerPlacement = { relayId: string; daemon: AgentSessionRunDaemon }

/** Only a pooled run records the lease's tag; a chat's own relayed run never does. */
export function pooledRelayRunFromRecord(record: AgentSessionRecord): PooledRelayRun | null {
  const run = providerRelayPlacedRun(record)
  const workload = run?.placement.workload
  return run && workload
    ? { relayId: run.placement.relayId, daemon: run.placement.daemon, workload }
    : null
}

/** Only a pooled run records the lease's tag; a chat's own relayed run never does. */
export function pooledRelayRunOf(sessionId: string): PooledRelayRun | null {
  const run = providerRelayPlacedRunOf(sessionId)
  const workload = run?.placement.workload
  return run && workload
    ? { relayId: run.placement.relayId, daemon: run.placement.daemon, workload }
    : null
}

/**
 * The chat's pooled run as only its daemon start answers it: kept (its relay, now listed for this
 * chat), or gone (null). One that may run but can't be reached refuses the start, as a chat's own
 * kept agent does, so no second writer starts beside it.
 */
export async function pooledRelayRunGate(
  sessionId: string,
  options?: ProviderRelayRunGateOptions
): Promise<KeptProviderRelay | null> {
  const verdict = await providerRelayRunGate(sessionId, 'gone', options)
  if (verdict === 'gone') {
    if (providerRelayRebinding(sessionId)) {
      throw new KeptProviderRelayEndedError(sessionId)
    }
    return null
  }
  const kept = verdict === 'kept' ? keptProviderRelay(sessionId) : undefined
  if (!kept) {
    throw new KeptProviderRelayUnreachableError(
      sessionId,
      verdict === 'kept' ? 'held-by-other' : 'unreachable'
    )
  }
  if (
    kept.info.exit !== null &&
    !keptProviderRelayAttachable(kept.info, kept.reportsOutputEnded, kept.daemonInstance)
  ) {
    const connected = (await connectedRelayClient(kept.channel.client)) !== null
    return settleEndedKeptProviderRelay(sessionId, kept, {
      connected,
      ...(options?.requireTreeCloseProof ? { requireTreeCloseProof: true } : {})
    })
  }
  return kept
}
