import type { AgentSessionRunPlacement } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import { settleProviderRelay } from './provider-relay-ownership'
import {
  keptProviderRelay,
  providerRelayRunAskProvenGone,
  type ProviderRelayRunGoneProof,
  type ProviderRelayRunUnknownRequirement
} from './provider-relay-launch-inventory'

/**
 * The app's kept row for this run's relay names the same relay under the now-unreachable start
 * and its snapshot records positive tree-close proof alongside the root's exit. A root exit
 * without `treeCloseProven` (natural exit with no close, or `treeCloseUnproven`) is not terminal
 * evidence under an unreachable start: only both processes independently proven gone settles it.
 */
export function keptSnapshotRecordsExit(
  sessionId: string,
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
): boolean {
  const kept = keptProviderRelay(sessionId)
  return (
    kept !== undefined &&
    kept.daemonInstance === placement.daemon.instance &&
    kept.info.relayId === placement.relayId &&
    kept.info.exit !== null &&
    kept.info.treeCloseProven === true &&
    kept.info.treeCloseUnproven !== true
  )
}

export function adoptConcurrentGone(
  chatKey: string,
  ask: number | null,
  req: ProviderRelayRunUnknownRequirement,
  settleOwnRetention: () => void,
  forget: () => void
): { verdict: 'gone'; goneProof: ProviderRelayRunGoneProof } | null {
  if (ask === null) {
    return null
  }
  const prior = providerRelayRunAskProvenGone(
    chatKey,
    ask,
    req.instance,
    req.relayId,
    req.requireTreeCloseProof,
    req.requireFresh
  )
  if (!prior) {
    return null
  }
  if (prior.retention === 'all') {
    settleProviderRelay(req.instance, req.relayId)
  } else if (prior.retention === 'observation') {
    settleOwnRetention()
  }
  forget()
  return { verdict: 'gone', goneProof: prior }
}
