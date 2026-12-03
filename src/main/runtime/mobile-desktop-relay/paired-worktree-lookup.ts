import { describeRelayHost, relayHostFence } from './mobile-relay-host-descriptions'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { PairedWorktreeIndex } from './paired-worktree-index'
import type { ServerWorktreeRows } from './mobile-relay-host-catalog'
import { withinFetchBound } from './server-worktree-fetch'

/** Below a plugin's 2 s readContext poll; a miss answers null instead of holding the call. */
export const PAIRED_WORKTREE_LOOKUP_FETCH_TIMEOUT_MS = 1_500
/** A workspace the server does not list must not turn every call into a worktree.ps. */
export const PAIRED_WORKTREE_LOOKUP_MISS_REFETCH_MS = 10_000

export type PairedWorktreeLookupDeps = {
  hosts: MobileDesktopRelayHosts
  serverRows: ServerWorktreeRows
  /** Rows every earlier read noted; cold until one did. */
  worktreeIndex: PairedWorktreeIndex
  /** Miss timestamps, shared with the workspace-context lookup so one throttle covers both. */
  missFetchedAt: Map<string, number>
  now?: () => number
}

/**
 * A paired server's row a plugin call resolves to: the raw worktree id and the pairing revision
 * whose rows named it.
 *
 * The revision travels beside the id so a caller can pin the forwarded call with
 * `expectedPairingRevision`; a source that cannot vouch for one leaves it absent.
 */
export type PairedWorktreeResolution = {
  worktreeId: string
  pairingRevision?: number
}

/**
 * The raw worktree id a paired server knows a workspace by, for a caller that cannot wait for an
 * earlier row read — a plugin Git call can arrive before any workspace context was resolved, and
 * the index is written only by such a read.
 *
 * A miss therefore refreshes the server's rows once, bounded and throttled: only a reachable host
 * the server really does not list answers null. Why its own module: the catalog's class is at the
 * file-size gate, and this path needs no other part of it.
 */
export async function resolvePairedWorktreeId(
  deps: PairedWorktreeLookupDeps,
  environmentId: string,
  instanceId: string
): Promise<PairedWorktreeResolution | null> {
  // Even a hot index hit lists hosts first: an entry noted under an earlier pairing must not be
  // forwarded to the server as it is paired now.
  const initialListing = await deps.hosts.list()
  const host = describeRelayHost(initialListing, environmentId)
  if (!host) {
    return null
  }
  const fence = relayHostFence(host.identity)
  const resolved = (worktreeId: string): PairedWorktreeResolution => ({
    worktreeId,
    pairingRevision: host.identity.pairingRevision
  })
  // Rows the desktop already holds can be newer than the index: another caller can refresh them
  // without noting them here, and a stale entry would then route the write to a replaced checkout.
  // Read and re-note them before the index is trusted.
  await deps.serverRows.sync(initialListing)
  const heldRows = deps.serverRows.rows(environmentId, fence)
  if (heldRows) {
    deps.worktreeIndex.note(environmentId, fence, heldRows)
    const held = deps.worktreeIndex.find(environmentId, fence, instanceId)
    if (held !== null) {
      return resolved(held)
    }
  }
  if (host.health !== 'available') {
    return null
  }
  const now = (deps.now ?? Date.now)()
  const missKey = `paired-worktree\0${environmentId}\0${fence}\0${instanceId}`
  const lastFetch = deps.missFetchedAt.get(missKey)
  if (lastFetch !== undefined && now - lastFetch < PAIRED_WORKTREE_LOOKUP_MISS_REFETCH_MS) {
    // The rows this pairing holds were read and noted above, with no await since: this window only
    // means the answer stays null instead of fetching again.
    return null
  }
  if (deps.missFetchedAt.size >= 64) {
    deps.missFetchedAt.clear()
  }
  deps.missFetchedAt.set(missKey, now)
  const refreshed = await withinFetchBound(
    deps.serverRows.refresh(environmentId, host).catch(() => undefined),
    PAIRED_WORKTREE_LOOKUP_FETCH_TIMEOUT_MS
  )
  const postListing = refreshed ?? (await deps.hosts.list())
  const current = postListing.environments.find((environment) => environment.id === environmentId)
  // The request belongs to the pairing that admitted its fetch.
  if (!current || relayHostFence(current) !== relayHostFence(host.identity)) {
    return null
  }
  const currentFence = relayHostFence(current)
  const rows = deps.serverRows.rows(environmentId, currentFence)
  if (!rows) {
    return null
  }
  deps.worktreeIndex.note(environmentId, currentFence, rows)
  const found = deps.worktreeIndex.find(environmentId, currentFence, instanceId)
  if (found !== null) {
    deps.missFetchedAt.delete(missKey)
  }
  return found === null ? null : resolved(found)
}
