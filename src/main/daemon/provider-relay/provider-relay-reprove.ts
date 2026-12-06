import type { ProviderRelay } from './provider-relay'
import type { ProviderRelayHost } from './provider-relay-host'

/** Fault A2 (upstream issue stablyai/orca#57697): an ended relay whose root close could not prove
 * its descendant tree. Re-check the process table: once the tree is proven gone the close settles
 * and the relay can leave the listing. Live/unproven trees stay retryable; the unknown hang length
 * is recorded honestly, never bounded by fiat. */
export async function reproveRelayTreeExited(relay: ProviderRelay): Promise<boolean> {
  if (relay.live || relay.disposed || relay.attachment !== null) {
    return false
  }
  const tree = relay.options.tree
  if (tree === undefined) {
    return false
  }
  await tree.refresh?.()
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
