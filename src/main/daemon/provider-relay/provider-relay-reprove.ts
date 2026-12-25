import type { ProviderRelay } from './provider-relay'
import type { ProviderRelayHost } from './provider-relay-host'
import type { VerifyDescendantSnapshotReadonlyDeps } from '../../pty/process-retirement/pty-descendant-observation'

/** Re-verifies an ended relay whose root close could not prove its descendant tree.
 * Re-checks the retained snapshot read-only: once the tree is proven gone the close settles and
 * the relay can leave the listing. A still-alive descendant is reported as 'live' and stays
 * running — reprove never terminates anything. Unverifiable evidence (missing snapshot, duplicate
 * PIDs, unreadable table, a single absence, or missing containment proof for post-capture forks)
 * stays retryable.
 *
 * The recheck runs the reaper's reverify, never its reap: reap's verification ladder terminates
 * identity-matched live descendants (SIGTERM escalating to SIGKILL) and kills the root. Windows
 * trees (which never snapshot and whose held root is gone) honestly stay 'unverifiable' here. */
export async function reproveRelayTreeExited(
  relay: ProviderRelay,
  deps?: VerifyDescendantSnapshotReadonlyDeps
): Promise<boolean> {
  if (relay.live || relay.disposed || relay.attachment !== null) {
    return false
  }
  const tree = relay.options.tree
  const verdict = await tree?.reverify?.(deps)
  if (verdict !== 'exited') {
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
