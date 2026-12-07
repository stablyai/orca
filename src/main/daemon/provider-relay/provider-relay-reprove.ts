import type { ProviderRelay } from './provider-relay'
import type { ProviderRelayHost } from './provider-relay-host'

/** Fault A2 (upstream issue stablyai/orca#57697): an ended relay whose root close could not prove
 * its descendant tree. Re-check the process table: once the tree is proven gone the close settles
 * and the relay can leave the listing. Live/unproven trees stay retryable; the unknown hang length
 * is recorded honestly, never bounded by fiat.
 *
 * The recheck runs the reaper's reap, not its refresh: after the root's exit refresh is a no-op and
 * only reap advances treeVerdict from the retained snapshot against a fresh table. A reaper that
 * reaps nothing (no captured snapshot, a still-live tree) stays unverifiable or live, so the relay
 * stays listed exactly as before. */
export async function reproveRelayTreeExited(relay: ProviderRelay): Promise<boolean> {
  if (relay.live || relay.disposed || relay.attachment !== null) {
    return false
  }
  const tree = relay.options.tree
  if (tree === undefined) {
    return false
  }
  await tree.reap()
  if (tree.treeVerdict !== 'exited') {
    return false
  }
  return relay.closeState.settleReprovedTree()
}

/** Reclaim hook the host fires on detach and on attach: settle-then-remove, best-effort. */
export function reclaimUnprovenProviderRelay(
  host: ProviderRelayHost,
  relay: ProviderRelay,
  logReproved?: (relayId: string) => void
): void {
  void reproveRelayTreeExited(relay)
    .then((proved) => {
      if (proved) {
        logReproved?.(relay.relayId)
        host.removeIfFinished(relay)
      }
    })
    .catch(() => {})
}
