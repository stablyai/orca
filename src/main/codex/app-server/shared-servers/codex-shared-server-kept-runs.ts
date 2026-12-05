import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRunDaemon } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  keptProviderRelay,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { providerRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { providerRelayRebinding } from '../../../provider-relay/provider-relay-kept-rebind'
import { keptProviderRelayAttachable } from '../../../provider-relay/provider-relay-launch-inventory'
import { connectedRelayClient } from '../../../provider-relay/provider-relay-connected-client'
import { settleEndedKeptProviderRelay } from '../../../provider-relay/provider-relay-ended-settlement'
import {
  providerRelayPlacedRun,
  providerRelayPlacedRunOf
} from '../../../provider-relay/provider-relay-placed-records'
import {
  keptProviderRelayStart,
  providerRelayDeleteRunCurrent,
  providerRelayDeleteRunGate,
  type ProviderRelayDeleteRun
} from '../../../provider-relay/provider-relay-delete-proof'

/** A chat's last run on a shared server: which relay and daemon start, and its commands' tag. */
export type CodexPooledRun = { relayId: string; daemon: AgentSessionRunDaemon; workload: string }

/** Where a relayed shared server runs, for its chats' run placements. */
export type CodexPooledServerPlacement = { relayId: string; daemon: AgentSessionRunDaemon }

/** Only a pooled run records the lease's tag; a chat's own relayed run never does. */
export function codexPooledRunFromRecord(record: AgentSessionRecord): CodexPooledRun | null {
  const run = providerRelayPlacedRun(record)
  const workload = run?.placement.workload
  return run && workload
    ? { relayId: run.placement.relayId, daemon: run.placement.daemon, workload }
    : null
}

/** Only a pooled run records the lease's tag; a chat's own relayed run never does. */
export function codexPooledRunOf(sessionId: string): CodexPooledRun | null {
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
export async function codexPooledRunGate(sessionId: string): Promise<KeptProviderRelay | null> {
  const verdict = await providerRelayRunGate(sessionId, 'gone')
  if (verdict === 'gone') {
    if (providerRelayRebinding(sessionId)) {
      throw new KeptProviderRelayEndedError(sessionId)
    }
    return null
  }
  const kept = verdict === 'kept' ? keptProviderRelay(sessionId) : undefined
  if (!kept) {
    throw new KeptProviderRelayUnreachableError(sessionId)
  }
  if (kept.info.exit !== null && !keptProviderRelayAttachable(kept.info, kept.reportsOutputEnded)) {
    const connected = (await connectedRelayClient(kept.channel.client)) !== null
    return settleEndedKeptProviderRelay(sessionId, kept, { connected })
  }
  return kept
}

/** Whether `captured` (the record's run when a delete began) is the pooled run `run`. */
export function codexPooledRunIs(captured: ProviderRelayDeleteRun, run: CodexPooledRun): boolean {
  return (
    captured.workload === run.workload &&
    captured.relayId === run.relayId &&
    captured.daemon.instance === run.daemon.instance &&
    captured.daemon.pid === run.daemon.pid &&
    captured.daemon.startedAtMs === run.daemon.startedAtMs
  )
}

/**
 * A delete's ask: the pooled run `captured` as its daemon start answers for that run alone. Kept: its
 * relay, only when that relay is the run's own on the run's own daemon start, checked before any
 * settlement of an ended one; gone: null. Anything else, or a record that names another run by the
 * end, refuses (KeptProviderRelayUnreachableError), so a delete never ends on another run's answer.
 */
export async function codexPooledRunGateForDelete(
  sessionId: string,
  captured: ProviderRelayDeleteRun
): Promise<KeptProviderRelay | null> {
  const verdict = await providerRelayDeleteRunGate(sessionId, captured)
  if (verdict === 'gone') {
    if (providerRelayRebinding(sessionId)) {
      throw new KeptProviderRelayEndedError(sessionId)
    }
    return null
  }
  const kept = verdict === 'kept' ? keptProviderRelay(sessionId) : undefined
  if (
    !kept ||
    kept.info.relayId !== captured.relayId ||
    keptProviderRelayStart(kept) !== captured.daemon.instance
  ) {
    throw new KeptProviderRelayUnreachableError(sessionId)
  }
  if (kept.info.exit !== null && !keptProviderRelayAttachable(kept.info, kept.reportsOutputEnded)) {
    const connected = (await connectedRelayClient(kept.channel.client)) !== null
    await settleEndedKeptProviderRelay(sessionId, kept, { connected })
    // Its settlement may close, verify or ask again: all of it must still be about this run.
    if (!providerRelayDeleteRunCurrent(sessionId, captured)) {
      throw new KeptProviderRelayUnreachableError(sessionId)
    }
    return null
  }
  return kept
}

/** The launch key a shared server's relay was named with (`codex-pool:<key>:<id>`). */
export function codexSharedRelayServerKey(chatKey: string): string | null {
  const [prefix, key] = chatKey.split(':')
  return prefix === 'codex-pool' && key ? key : null
}
