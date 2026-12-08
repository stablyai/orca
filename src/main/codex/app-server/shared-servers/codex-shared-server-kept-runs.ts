import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  keptProviderRelay,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { providerRelayRebinding } from '../../../provider-relay/provider-relay-kept-rebind'
import { keptProviderRelayAttachable } from '../../../provider-relay/provider-relay-launch-inventory'
import { settleEndedKeptProviderRelayForDelete } from '../../../provider-relay/provider-relay-ended-settlement'
import {
  keptProviderRelayStart,
  providerRelayDeleteRunCurrent,
  providerRelayDeleteRunGate,
  type ProviderRelayDeleteRun
} from '../../../provider-relay/provider-relay-delete-proof'
import type { PooledRelayRun } from '../../../provider-relay/provider-relay-pooled-runs'

export {
  pooledRelayRunFromRecord as codexPooledRunFromRecord,
  pooledRelayRunGate as codexPooledRunGate,
  pooledRelayRunOf as codexPooledRunOf,
  type PooledRelayRun as CodexPooledRun,
  type PooledRelayServerPlacement as CodexPooledServerPlacement
} from '../../../provider-relay/provider-relay-pooled-runs'

/** Whether `captured` (the record's run when a delete began) is the pooled run `run`. */
export function codexPooledRunIs(captured: ProviderRelayDeleteRun, run: PooledRelayRun): boolean {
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
  if (!providerRelayDeleteRunCurrent(sessionId, captured)) {
    throw new KeptProviderRelayUnreachableError(sessionId)
  }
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
  if (
    kept.info.exit !== null &&
    !keptProviderRelayAttachable(kept.info, kept.reportsOutputEnded, kept.daemonInstance)
  ) {
    return settleEndedKeptProviderRelayForDelete(sessionId, kept, captured)
  }
  return kept
}

/** The launch key a shared server's relay was named with (`codex-pool:<key>:<id>`). */
export function codexSharedRelayServerKey(chatKey: string): string | null {
  const [prefix, key] = chatKey.split(':')
  return prefix === 'codex-pool' && key ? key : null
}
